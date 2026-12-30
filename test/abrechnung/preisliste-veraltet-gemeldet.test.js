import assert from "node:assert/strict";
import { test } from "node:test";

import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { LEERE_PREISLISTE } from "../gemeinsam/preisliste-saat.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { PREISLISTE_ERFRAGEN, sendeGanz, starteTelnyxMitPreisliste, telnyxNenntPreisliste, ZWEI_FASSUNGEN } from "./preisliste-anbieter.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const LAUF = "preisliste";
const KENNUNG = "preisliste:veraltet";
const STUNDE_MS = 3_600_000;
const TAG_MS = 24 * STUNDE_MS;

async function haltAn(srv) {
  await srv.hintergrund.abwarten();
  await srv.hintergrund.anhalten();
  await srv.uhr.anhalten();
}

async function starteMitGeladenerPreisliste(t) {
  const betterStack = await starteBetterStackAttrappe();
  t.after(() => betterStack.close());
  const telnyx = await starteTelnyxMitPreisliste(t, sendeGanz(ZWEI_FASSUNGEN.alt));
  const srv = await starteHermesAufTestdatenbank({ vorStart: LEERE_PREISLISTE, env: { ...telnyx.umgebung, BETTERSTACK_ALERT_URL: betterStack.url } });
  t.after(() => srv.stop());
  await haltAn(srv);
  assert.notEqual(await srv.preislisteStand(), null, "beim Start ist die Preisliste geladen");
  return { srv, telnyx, betterStack };
}

async function telnyxFaelltAus({ zurueckziehen, nachbau }) {
  await zurueckziehen();
  const ausfall = await nachbau.bestelle({ ...PREISLISTE_ERFRAGEN, status: 500, inhalt: "", anzahl: "alle" });
  return {
    async beenden(t) {
      await nachbau.nimmZurueck(ausfall);
      return telnyxNenntPreisliste(t, nachbau, sendeGanz(ZWEI_FASSUNGEN.neu));
    },
  };
}

async function laufNach({ srv }, ms) {
  await srv.uhr.vorstellen(ms);
  await Promise.allSettled([srv.hintergrund.starte(LAUF)]);
}

async function starteNeuVierTageNachDerPruefung(t, { srv }, umgebung) {
  await srv.sql("UPDATE telnyx_preisliste SET geprueft_am = geprueft_am - interval '4 days'");
  const neuer = await srv.neustart({ env: umgebung });
  t.after(() => neuer.stop());
  await haltAn(neuer);
  return neuer;
}

const meldungen = ({ betterStack }) => betterStack.meldungen.filter(({ id }) => id === KENNUNG);
const stati = (hermes) => meldungen(hermes).map(({ status }) => status);

test("Scheitert die Prüfung der Preisliste länger als drei Tage, erfährt es der Betreiber genau einmal", ZEITGRENZE, async (t) => {
  const hermes = await starteMitGeladenerPreisliste(t);
  await telnyxFaelltAus(hermes.telnyx);

  await laufNach(hermes, 71 * STUNDE_MS);
  assert.deepEqual(stati(hermes), [], "nach 71 Stunden gilt die Preisliste noch nicht als veraltet");
  await laufNach(hermes, 2 * STUNDE_MS);
  assert.deepEqual(stati(hermes), ["alert"], "nach 73 Stunden erfährt es der Betreiber");
  assert.match(meldungen(hermes)[0].text, /Preisliste[^]*drei Tage/);

  await laufNach(hermes, STUNDE_MS);
  await laufNach(hermes, 7 * STUNDE_MS);
  await laufNach(hermes, 30 * TAG_MS);
  assert.deepEqual(stati(hermes), ["alert"], "spätere Läufe melden es nicht noch einmal");
});

test("Hat ein Server die veraltete Preisliste gemeldet, meldet ein anderer sie nicht noch einmal", ZEITGRENZE, async (t) => {
  const hermes = await starteMitGeladenerPreisliste(t);
  await telnyxFaelltAus(hermes.telnyx);
  const erster = await starteNeuVierTageNachDerPruefung(t, hermes);
  assert.deepEqual(stati(hermes), ["alert"], "der erste Server meldet die veraltete Preisliste");

  const zweiter = await erster.neustart();
  t.after(() => zweiter.stop());
  await haltAn(zweiter);

  assert.deepEqual(stati(hermes), ["alert"]);
});

test("Eine unveränderte Preisliste, die Hermes täglich erfolgreich prüft, gilt auch nach fünf Tagen nicht als veraltet", ZEITGRENZE, async (t) => {
  const hermes = await starteMitGeladenerPreisliste(t);

  for (const pruefung of [TAG_MS, TAG_MS, TAG_MS, TAG_MS, TAG_MS]) await laufNach(hermes, pruefung);

  const { datei } = hermes.telnyx;
  assert.equal(datei.anfragen.length, 1, "Telnyx nennt immer dieselbe Datei");
  assert.deepEqual(stati(hermes), []);
});

test("Gelingt die erste Prüfung der Preisliste nach vier Tagen Pause, bekommt der Betreiber keine Meldung", ZEITGRENZE, async (t) => {
  const hermes = await starteMitGeladenerPreisliste(t);

  await laufNach(hermes, 4 * TAG_MS);

  assert.deepEqual(stati(hermes), []);
});

test("Gelingt die Prüfung der veralteten Preisliste wieder, ist der Vorfall behoben, und veraltet sie erneut, erfährt es der Betreiber wieder", ZEITGRENZE, async (t) => {
  const hermes = await starteMitGeladenerPreisliste(t);
  const ausfall = await telnyxFaelltAus(hermes.telnyx);
  await laufNach(hermes, 4 * TAG_MS);

  const wiederDa = await ausfall.beenden(t);
  await laufNach(hermes, STUNDE_MS);
  assert.deepEqual(stati(hermes), ["alert", "resolved"]);

  await telnyxFaelltAus(wiederDa);
  await laufNach(hermes, 4 * TAG_MS);
  assert.deepEqual(stati(hermes), ["alert", "resolved", "alert"]);
});

test("Nimmt Better Stack die Entwarnung zur veralteten Preisliste nicht an, kommt sie eine Stunde später noch einmal und danach nicht mehr", ZEITGRENZE, async (t) => {
  const hermes = await starteMitGeladenerPreisliste(t);
  const ausfall = await telnyxFaelltAus(hermes.telnyx);
  await laufNach(hermes, 4 * TAG_MS);
  await ausfall.beenden(t);
  hermes.betterStack.antworteMit(500);
  await laufNach(hermes, STUNDE_MS);
  hermes.betterStack.antworteMit(200);

  await laufNach(hermes, STUNDE_MS);
  await laufNach(hermes, STUNDE_MS);

  assert.deepEqual(stati(hermes), ["alert", "resolved", "resolved"]);
});

test("Fehlt der Telnyx-Schlüssel inzwischen, erfährt der Betreiber trotzdem, dass die Preisliste veraltet ist", ZEITGRENZE, async (t) => {
  const hermes = await starteMitGeladenerPreisliste(t);

  await starteNeuVierTageNachDerPruefung(t, hermes, { TELNYX_API_KEY: "" });

  assert.deepEqual(stati(hermes), ["alert"]);
});
