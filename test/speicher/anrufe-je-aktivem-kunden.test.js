import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { gesendeteSummen, leitzahl, starteHermesMitExport } from "./kundenkennzahlen-hermes.js";

const ZEITGRENZE = { timeout: 120_000 };
const HAEUFIGKEIT = "haeufigkeit";
const MITTWOCH_DANACH = "2027-01-13T10:00:00.000Z";
const MITTWOCH_NACH_DER_FOLGEWOCHE = "2027-01-20T10:00:00.000Z";
const IN_DER_FOLGEWOCHE = { beginn: "2027-01-13T10:00:00.000Z", abgehoben: "2027-01-13T10:00:10.000Z", ende: "2027-01-13T10:02:00.000Z" };
const AUSGEHEND = { richtung: "outbound" };
const EINGEHEND = { richtung: "inbound", ergebnis: null };
const MAILBOX = { ergebnis: { reached: "mailbox" } };
const NICHT_ABGEHOBEN = { abgehoben: null, zusammenfassung: null, ergebnis: null, auswertung: null };

const hermes = await starteHermesMitExport(after);

beforeEach(() => hermes.leere());

const kundennummern = (anzahl, ab = 1) => Array.from({ length: anzahl }, (_leer, nummer) => `kunde-${ab + nummer}`);

async function legeKundenAn(kunden) {
  for (const kunde of kunden) await hermes.legeKundenAn(kunde);
}

async function jederTelefoniert(kunden, name, angaben) {
  for (const kunde of kunden) await hermes.legeAnrufAn(`${name}-${kunde}`, kunde, angaben);
}

async function haeufigkeitUeberall(t) {
  return { tabelle: await hermes.festgehalteneSummen(HAEUFIGKEIT), export: gesendeteSummen(await hermes.naechsterExport(t), HAEUFIGKEIT) };
}

const inTabelleUndExport = (...summen) => ({ tabelle: summen, export: summen });

test("Hatten zwei Kunden in der Woche zusammen fünf Anrufe mit Ergebnis, hält Hermes 5 zu 2 fest, auch wenn einer kein Abo hat, und ein Kunde ohne Anruf zählt nicht", ZEITGRENZE, async (t) => {
  await hermes.legeZahlendenKundenAn("kunde-zahlend");
  await hermes.legeKundenAn("kunde-ohne-abo");
  await hermes.legeZahlendenKundenAn("kunde-ohne-anruf");
  await hermes.legeAnrufAn("anruf-1", "kunde-zahlend");
  await hermes.legeAnrufAn("anruf-2", "kunde-zahlend");
  await hermes.legeAnrufAn("anruf-3", "kunde-zahlend", EINGEHEND);
  await hermes.legeAnrufAn("anruf-4", "kunde-ohne-abo");
  await hermes.legeAnrufAn("anruf-5", "kunde-ohne-abo");
  await hermes.legeAnrufAn("anruf-mailbox", "kunde-ohne-abo", MAILBOX);

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await haeufigkeitUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 5 zu 2"));
});

test("Ein Kunde, dessen Anrufe alle scheiterten, zählt als aktiv", ZEITGRENZE, async (t) => {
  await legeKundenAn(["kunde-erfolg", "kunde-pech"]);
  await hermes.legeAnrufAn("anruf-erfolg", "kunde-erfolg");
  await hermes.legeAnrufAn("anruf-mailbox", "kunde-pech", MAILBOX);
  await hermes.legeAnrufAn("anruf-nicht-abgehoben", "kunde-pech", NICHT_ABGEHOBEN);

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await haeufigkeitUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 1 zu 2"));
});

test("Der Betreiber und ein Kunde, der nur Diagnoseanrufe hatte, zählen nicht als aktive Kunden", ZEITGRENZE, async (t) => {
  await legeKundenAn(["kunde-echt", "kunde-diagnose"]);
  await hermes.legeAnrufAn("anruf-echt", "kunde-echt");
  await hermes.legeAnrufAn("anruf-diagnose", "kunde-diagnose", { diagnose: true });
  await hermes.legeAnrufAn("anruf-betreiber", BOOTSTRAP_TENANT_ID);

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await haeufigkeitUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 1 zu 1"));
});

test("Hat in der Woche niemand telefoniert, hält Hermes 0 zu 0 fest und sendet keinen Wert", ZEITGRENZE, async (t) => {
  await hermes.legeZahlendenKundenAn("kunde-still");

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await haeufigkeitUeberall(t), { tabelle: ["2027-01-04 gesamt gesamt: 0 zu 0"], export: [] });
});

test("Telefonieren zwölf Kunden in beide Richtungen, stehen 24 ausgehende und 12 eingehende Ergebnisse jeweils den zwölf aktiven Kunden gegenüber", ZEITGRENZE, async (t) => {
  const kunden = kundennummern(12);
  await legeKundenAn(kunden);
  await jederTelefoniert(kunden, "ausgehend-1", AUSGEHEND);
  await jederTelefoniert(kunden, "ausgehend-2", AUSGEHEND);
  await jederTelefoniert(kunden, "eingehend", EINGEHEND);

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(
    await haeufigkeitUeberall(t),
    inTabelleUndExport("2027-01-04 gesamt gesamt: 36 zu 12", "2027-01-04 richtung inbound: 12 zu 12", "2027-01-04 richtung outbound: 24 zu 12"),
  );
});

for (const { angerufene, wo, erwartet } of [
  { angerufene: 9, wo: "weder in der Tabelle noch im Export", erwartet: ["2027-01-04 gesamt gesamt: 30 zu 12", "2027-01-04 richtung outbound: 12 zu 12"] },
  { angerufene: 10, wo: "in der Tabelle und im Export", erwartet: ["2027-01-04 gesamt gesamt: 32 zu 12", "2027-01-04 richtung inbound: 20 zu 12", "2027-01-04 richtung outbound: 12 zu 12"] },
]) {
  test(`Wurden ${angerufene} von zwölf Kunden je zweimal angerufen, stehen eingehende Anrufe ${wo}`, ZEITGRENZE, async (t) => {
    await legeKundenAn(kundennummern(12));
    await jederTelefoniert(kundennummern(12), "ausgehend", AUSGEHEND);
    await jederTelefoniert(kundennummern(angerufene), "eingehend-1", EINGEHEND);
    await jederTelefoniert(kundennummern(angerufene), "eingehend-2", EINGEHEND);

    await hermes.laufAm(MITTWOCH_DANACH);

    assert.deepEqual(await haeufigkeitUeberall(t), inTabelleUndExport(...erwartet));
  });
}

test("Telefonieren sechs Kunden nur ausgehend und fünf andere nur eingehend, stehen beide Richtungen zusammen unter „andere“", ZEITGRENZE, async (t) => {
  await legeKundenAn(kundennummern(11));
  await jederTelefoniert(kundennummern(6), "ausgehend", AUSGEHEND);
  await jederTelefoniert(kundennummern(5, 7), "eingehend", EINGEHEND);

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await haeufigkeitUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 11 zu 11", "2027-01-04 richtung andere: 11 zu 11"));
});

test("Sind zwei Wochen festgehalten, sendet Hermes die Gesamtwerte beider Wochen, die Richtungen aber nur aus der neueren, auch wenn dort eine Richtung fehlt", ZEITGRENZE, async (t) => {
  const kunden = kundennummern(10);
  await legeKundenAn(kunden);
  await jederTelefoniert(kunden, "ausgehend", AUSGEHEND);
  await jederTelefoniert(kunden, "eingehend", EINGEHEND);
  await jederTelefoniert(kunden, "ausgehend-spaeter", { ...AUSGEHEND, ...IN_DER_FOLGEWOCHE });

  await hermes.laufAm(MITTWOCH_NACH_DER_FOLGEWOCHE);

  assert.deepEqual(gesendeteSummen(await hermes.naechsterExport(t), HAEUFIGKEIT), [
    "2027-01-04 gesamt gesamt: 20 zu 10",
    "2027-01-11 gesamt gesamt: 10 zu 10",
    "2027-01-11 richtung outbound: 10 zu 10",
  ]);
});

test("Eine Woche, für die bisher nur „Kunden mit Ergebnis“ feststeht, bekommt die Häufigkeit nachgetragen, und die festgehaltene Zahl bleibt gleich", ZEITGRENZE, async (t) => {
  await hermes.sql("INSERT INTO kundenkennzahl (zeitraum, kennzahl, merkmal, auspraegung, zaehler, nenner) VALUES ('2027-01-04', 'kunden_mit_ergebnis', 'gesamt', 'gesamt', 7, 9)");
  await hermes.legeZahlendenKundenAn("kunde-aktiv");
  await hermes.legeAnrufAn("anruf-aktiv", "kunde-aktiv");

  await hermes.laufAm(MITTWOCH_DANACH);

  const export_ = await hermes.naechsterExport(t);
  assert.deepEqual(
    { haeufigkeit: gesendeteSummen(export_, HAEUFIGKEIT), kundenMitErgebnis: leitzahl(export_, "2027-01-04") },
    { haeufigkeit: ["2027-01-04 gesamt gesamt: 1 zu 1"], kundenMitErgebnis: { mitErgebnis: [7], zahlende: [9] } },
  );
});
