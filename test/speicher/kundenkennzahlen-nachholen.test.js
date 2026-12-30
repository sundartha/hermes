import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { leitzahl, starteHermesMitExport } from "./kundenkennzahlen-hermes.js";

const ZEITGRENZE = { timeout: 120_000 };
const ANRUFE_BLEIBEN_30_TAGE = { RETENTION_DAYS: "30" };
const KEIN_WERT = { mitErgebnis: [], zahlende: [] };

const hermes = await starteHermesMitExport(after, ANRUFE_BLEIBEN_30_TAGE);

beforeEach(async () => {
  await hermes.sql("ALTER TABLE kundenkennzahl DROP CONSTRAINT IF EXISTS stoerung");
  await hermes.leere();
});

const anrufAm = (tag) => ({ beginn: `${tag}T10:00:00.000Z`, abgehoben: `${tag}T10:00:10.000Z`, ende: `${tag}T10:02:00.000Z` });

const festgehalteneWochen = async () => (await hermes.sql("SELECT zeitraum::text AS woche FROM kundenkennzahl WHERE kennzahl = 'kunden_mit_ergebnis' ORDER BY zeitraum")).rows.map(({ woche }) => woche);

test("War Hermes zwei Wochen aus, sendet es nach dem nächsten Lauf beide Wochen mit ihren eigenen Werten", ZEITGRENZE, async (t) => {
  await hermes.legeZahlendenKundenAn("kunde-a");
  await hermes.legeZahlendenKundenAn("kunde-b");
  await hermes.laufAm("2027-01-13T10:00:00.000Z");
  await hermes.legeAnrufAn("anruf-erste-woche", "kunde-a", anrufAm("2027-01-13"));
  await hermes.legeAnrufAn("anruf-zweite-woche-a", "kunde-a", anrufAm("2027-01-20"));
  await hermes.legeAnrufAn("anruf-zweite-woche-b", "kunde-b", anrufAm("2027-01-21"));

  await hermes.laufAm("2027-01-27T10:00:00.000Z");

  const export_ = await hermes.naechsterExport(t);
  assert.deepEqual(
    { "2027-01-11": leitzahl(export_, "2027-01-11"), "2027-01-18": leitzahl(export_, "2027-01-18") },
    { "2027-01-11": { mitErgebnis: [1], zahlende: [2] }, "2027-01-18": { mitErgebnis: [2], zahlende: [2] } },
  );
});

test("Wartet die letzte Woche noch auf einen offenen Anruf, holt Hermes die ausgefallene Woche davor trotzdem nach", ZEITGRENZE, async (t) => {
  await hermes.legeZahlendenKundenAn("kunde-offen");
  await hermes.legeAnrufAn("anruf-offen", "kunde-offen", { ...anrufAm("2027-01-17"), zusammenfassung: null, ergebnis: null, auswertung: "offen" });

  await hermes.laufAm("2027-01-18T02:00:00.000Z");

  const export_ = await hermes.naechsterExport(t);
  assert.deepEqual(
    { ausgefallen: leitzahl(export_, "2027-01-04"), wartend: leitzahl(export_, "2027-01-11") },
    { ausgefallen: { mitErgebnis: [0], zahlende: [1] }, wartend: KEIN_WERT },
  );
});

test("Hermes holt keine Woche nach, deren Anrufe nach der eingestellten Aufbewahrung von 30 Tagen schon gelöscht sein können", ZEITGRENZE, async () => {
  await hermes.laufAm("2027-02-10T10:00:00.000Z");

  assert.deepEqual(await festgehalteneWochen(), ["2027-01-18", "2027-01-25", "2027-02-01"]);
});

test("Lässt sich eine Woche nicht speichern, scheitert der Lauf und nennt sie, die anderen hält Hermes fest, und der nächste Lauf holt sie vollständig nach", ZEITGRENZE, async (t) => {
  await hermes.legeZahlendenKundenAn("kunde-stoerung");
  await hermes.legeAnrufAn("anruf-stoerung", "kunde-stoerung", anrufAm("2027-01-13"));
  await hermes.sql("ALTER TABLE kundenkennzahl ADD CONSTRAINT stoerung CHECK (zeitraum <> '2027-01-11')");

  await assert.rejects(hermes.laufAm("2027-01-27T10:00:00.000Z"), /kunden_mit_ergebnis ab 2027-01-11: .*stoerung/);
  const waehrendDerStoerung = await festgehalteneWochen();
  await hermes.sql("ALTER TABLE kundenkennzahl DROP CONSTRAINT stoerung");
  await hermes.laufAm("2027-01-27T11:00:00.000Z");

  assert.deepEqual(waehrendDerStoerung, ["2027-01-04", "2027-01-18"], "festgehaltene Wochen während der Störung");
  assert.deepEqual(leitzahl(await hermes.naechsterExport(t), "2027-01-11"), { mitErgebnis: [1], zahlende: [1] }, "die gestörte Woche nach dem nächsten Lauf");
});
