import { test } from "node:test";
import assert from "node:assert/strict";

import { GESUND, healthz, mitHealthz } from "../gemeinsam/healthz-zeitplan-abruf.js";
import { neueUhr, verzoegerteWarteschlange, wackeligeWarteschlange } from "../gemeinsam/pgboss-umgebung.js";

const ZEITGRENZE_MS = 120_000;
const MINUTE_MS = 60_000;
const TAG_MS = 24 * 60 * MINUTE_MS;
const RESERVE_MS = 15 * MINUTE_MS;
const ABFRAGE_FRIST_MS = 2000;
const ABRUFE = 10;
const HTTP_OK = 200;
const ALLES_GESUND = { status: HTTP_OK, koerper: GESUND };
const ueberfaellig = (anzahl) => ({ status: HTTP_OK, koerper: { ...GESUND, zeitplaeneUeberfaellig: anzahl } });

const naechsteRunde = () => new Promise((weiter) => setImmediate(weiter));

async function bis(bedingung) {
  while (!bedingung()) await naechsteRunde();
}

async function ruhen() {
  for (let runde = 0; runde < 50; runde++) await naechsteRunde();
}

async function zweiZeitplaeneAnDerGrenze(t) {
  const clock = neueUhr();
  const { queue, zustand } = await verzoegerteWarteschlange(t, { clock });
  const angemeldetMs = clock.now();
  await queue.plane("minutentakt", MINUTE_MS, async () => undefined);
  await queue.plane("tageslauf", TAG_MS, async () => undefined);
  await clock.setTime(angemeldetMs + MINUTE_MS + RESERVE_MS);
  t.mock.method(console, "error", () => {});
  return { clock, queue, zustand, vorstellen: (ms) => clock.setTime(clock.now() + ms) };
}

test("Herzschlag gemerkt: zehn gleichzeitige Abrufe von Healthz teilen sich eine Abfrage und bekommen dieselbe Antwort", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { queue, zustand, vorstellen } = await zweiZeitplaeneAnDerGrenze(t);
  await vorstellen(1);
  await ruhen();
  let angekommen = 0;
  let abfragen = 0;
  let beantwortet = false;
  const ueberfaellige = () => {
    angekommen++;
    return queue.ueberfaellige();
  };
  zustand.verzoegert = true;
  const abrufe = mitHealthz(ueberfaellige, (abruf) => Promise.all(Array.from({ length: ABRUFE }, abruf))).finally(() => {
    beantwortet = true;
  });
  await bis(() => angekommen === ABRUFE || beantwortet);
  while (!beantwortet) {
    abfragen += zustand.wartende.length;
    zustand.freigeben();
    await naechsteRunde();
  }
  zustand.verzoegert = false;
  assert.deepEqual(await abrufe, Array(ABRUFE).fill(ueberfaellig(1)));
  assert.equal(abfragen, 1, "Abfragen, die für zehn gleichzeitige Abrufe bei der Datenbank ankamen");
});

test("Herzschlag gemerkt: neun weitere Abrufe von Healthz in weniger als 60 Sekunden nach dem ersten nutzen dessen Ergebnis", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { clock, queue } = await zweiZeitplaeneAnDerGrenze(t);
  const ersterMs = clock.now();
  const antworten = await mitHealthz(queue.ueberfaellige, async (abruf) => {
    const gesammelt = [await abruf()];
    for (const nachMs of [1, 2, 1000, 10_000, 20_000, 30_000, 40_000, 50_000, MINUTE_MS - 1]) {
      await clock.setTime(ersterMs + nachMs);
      gesammelt.push(await abruf());
    }
    return gesammelt;
  });
  assert.deepEqual(antworten, Array(ABRUFE).fill(ALLES_GESUND), "eine neue Abfrage hätte den Zeitplan gemeldet, der 1 ms nach dem ersten Abruf überfällig wurde");
});

test("Herzschlag gemerkt: überschreitet ein Zeitplan 1 ms nach einem gesunden Abruf seine Reserve, meldet ihn der Abruf 60 Sekunden nach dem gesunden", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { queue, vorstellen } = await zweiZeitplaeneAnDerGrenze(t);
  assert.deepEqual(await healthz(queue), ALLES_GESUND);
  await vorstellen(MINUTE_MS);
  assert.deepEqual(await healthz(queue), ueberfaellig(1));
});

test("Herzschlag gemerkt: scheitert die Abfrage, meldet Healthz alle Zeitpläne und ist beim nächsten Abruf mit erreichbarer Datenbank sofort gesund", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { queue, zustand } = await wackeligeWarteschlange(t);
  zustand.ausfall = false;
  for (const name of ["erster", "zweiter"]) await queue.plane(name, TAG_MS, async () => undefined);
  t.mock.method(console, "error", () => {});
  zustand.ausfall = true;
  const gestoert = await healthz(queue);
  zustand.ausfall = false;
  assert.deepEqual(gestoert, ueberfaellig(2));
  assert.deepEqual(await healthz(queue), ALLES_GESUND);
});

test("Herzschlag gemerkt: hängt die Abfrage länger als 2 Sekunden, meldet Healthz alle Zeitpläne, und der nächste Abruf fragt neu statt das verspätete Ergebnis zu nehmen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { queue, zustand, vorstellen } = await zweiZeitplaeneAnDerGrenze(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  zustand.verzoegert = true;
  const haengend = healthz(queue);
  await bis(() => zustand.wartende.length > 0);
  t.mock.timers.tick(ABFRAGE_FRIST_MS);
  const nachDerFrist = await haengend;
  t.mock.timers.reset();
  zustand.verzoegert = false;
  zustand.freigeben();
  await ruhen();
  await vorstellen(1);
  assert.deepEqual(nachDerFrist, ueberfaellig(2));
  assert.deepEqual(await healthz(queue), ueberfaellig(1), "nur der Zeitplan, der jetzt überfällig ist");
});

test("Herzschlag gemerkt: antwortet die Datenbank nach 1999 ms, gilt ihre Antwort, und Healthz ist gesund", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { queue, zustand } = await zweiZeitplaeneAnDerGrenze(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  zustand.verzoegert = true;
  const antwort = healthz(queue);
  await bis(() => zustand.wartende.length > 0);
  t.mock.timers.tick(ABFRAGE_FRIST_MS - 1);
  zustand.verzoegert = false;
  zustand.freigeben();
  assert.deepEqual(await antwort, ALLES_GESUND);
});

test("Herzschlag gemerkt: ohne angemeldete Zeitpläne stellt Healthz keine Abfrage und startet pg-boss nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { queue, zustand } = await verzoegerteWarteschlange(t);
  zustand.verzoegert = true;
  const antwort = await healthz(queue);
  const abfragen = zustand.wartende.length;
  zustand.verzoegert = false;
  zustand.freigeben();
  assert.deepEqual(antwort, ALLES_GESUND);
  assert.equal(abfragen, 0, "Abfragen, die ohne Zeitpläne bei der Datenbank ankamen");
});
