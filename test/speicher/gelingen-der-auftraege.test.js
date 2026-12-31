import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { gesendeteSummen, starteHermesMitExport } from "./kundenkennzahlen-hermes.js";

const ZEITGRENZE = { timeout: 120_000 };
const GELINGEN = "gelingen";
const MITTWOCH_DANACH = "2027-01-13T10:00:00.000Z";
const NICHT_ABGEHOBEN = { status: "failed", abgehoben: null, zusammenfassung: null, ergebnis: null, auswertung: null };
const MAILBOX = { ergebnis: { reached: "mailbox" } };
const EINGEHEND = { richtung: "inbound", ergebnis: null };
const EINGEHEND_OHNE_ERGEBNIS = { ...EINGEHEND, zusammenfassung: null };

const hermes = await starteHermesMitExport(after);

beforeEach(() => hermes.leere());

const kundennummern = (anzahl) => Array.from({ length: anzahl }, (_leer, nummer) => `kunde-${nummer + 1}`);

async function legeKundenAn(kunden) {
  for (const kunde of kunden) await hermes.legeKundenAn(kunde);
}

async function jederTelefoniert(kunden, name, angaben) {
  for (const kunde of kunden) await hermes.legeAnrufAn(`${name}-${kunde}`, kunde, angaben);
}

async function gelingenUeberall(t) {
  return { tabelle: await hermes.festgehalteneSummen(GELINGEN), export: gesendeteSummen(await hermes.naechsterExport(t), GELINGEN) };
}

const inTabelleUndExport = (...summen) => ({ tabelle: summen, export: summen });

test("Haben sechs von zehn ausgehenden Aufträgen ein Ergebnis, hält Hermes 6 zu 10 fest, und eingehende Anrufe ändern das nicht", ZEITGRENZE, async (t) => {
  await legeKundenAn(["kunde-a", "kunde-b"]);
  await jederTelefoniert(["kunde-a", "kunde-b"], "ergebnis-1");
  await jederTelefoniert(["kunde-a", "kunde-b"], "ergebnis-2");
  await jederTelefoniert(["kunde-a", "kunde-b"], "ergebnis-3");
  await jederTelefoniert(["kunde-a", "kunde-b"], "mailbox", MAILBOX);
  await jederTelefoniert(["kunde-a", "kunde-b"], "nicht-abgehoben", { ...NICHT_ABGEHOBEN, fehlergrund: "no-answer" });
  await jederTelefoniert(["kunde-a", "kunde-b"], "eingehend", EINGEHEND);
  await hermes.legeAnrufAn("eingehend-ohne-ergebnis", "kunde-a", EINGEHEND_OHNE_ERGEBNIS);

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await gelingenUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 6 zu 10"));
});

const OHNE_ZUSAMMENFASSUNG = { zusammenfassung: null };
const ABGEHOBEN_ABGEBROCHEN = { status: "failed", ergebnis: null, auswertung: null, ...OHNE_ZUSAMMENFASSUNG };
const GRUENDE = [
  { auftrag: "bei dem besetzt war,", angaben: { ...NICHT_ABGEHOBEN, fehlergrund: "busy" }, grund: "busy" },
  { auftrag: "bei dem niemand abhob,", angaben: { ...NICHT_ABGEHOBEN, fehlergrund: "no-answer" }, grund: "no-answer" },
  { auftrag: "den der Anbieter mit 401 ablehnte,", angaben: { ...NICHT_ABGEHOBEN, fehlergrund: "not-placed:start-401" }, grund: "not-placed" },
  { auftrag: "den der Kunde vor dem Abheben abbrach,", angaben: { ...NICHT_ABGEHOBEN, status: "cancelled" }, grund: "canceled" },
  { auftrag: "der ohne Abheben und ohne Angabe endete,", angaben: NICHT_ABGEHOBEN, grund: "sonstige" },
  { auftrag: "der ohne Abheben mit einer unbekannten Angabe endete,", angaben: { ...NICHT_ABGEHOBEN, fehlergrund: "neue-angabe:invite-999" }, grund: "sonstige" },
  { auftrag: "der auf einer Mailbox landete,", angaben: MAILBOX, grund: "mailbox" },
  { auftrag: "der auf einer Mailbox landete und keine Zusammenfassung hat,", angaben: { ...MAILBOX, ...OHNE_ZUSAMMENFASSUNG }, grund: "mailbox" },
  { auftrag: "bei dem nach dem Abheben niemand sprach,", angaben: { ergebnis: { reached: "nobody" } }, grund: "niemand" },
  { auftrag: "bei dem nach dem Abheben niemand sprach und der keine Zusammenfassung hat,", angaben: { ergebnis: { reached: "nobody" }, ...OHNE_ZUSAMMENFASSUNG }, grund: "niemand" },
  { auftrag: "bei dem ein Mensch sprach, die Zusammenfassung aber fehlt,", angaben: OHNE_ZUSAMMENFASSUNG, grund: "ohne_zusammenfassung" },
  { auftrag: "bei dem ein Mensch sprach, die Zusammenfassung aber leer ist,", angaben: { zusammenfassung: "" }, grund: "ohne_zusammenfassung" },
  { auftrag: "der nach dem Abheben gar nicht ausgewertet wurde,", angaben: { ergebnis: null, ...OHNE_ZUSAMMENFASSUNG }, grund: "ohne_zusammenfassung" },
  { auftrag: "bei dem trotz Zusammenfassung unklar ist, wer dran war,", angaben: { ergebnis: { reached: null } }, grund: "unklar" },
  { auftrag: "der eine Zusammenfassung, aber kein Ergebnis hat,", angaben: { ergebnis: null }, grund: "unklar" },
  { auftrag: "bei dem der Sprachdienst nach dem Abheben ausfiel,", angaben: { ...ABGEHOBEN_ABGEBROCHEN, fehlergrund: "provider-error" }, grund: "provider-error" },
  { auftrag: "den die Inhaltsprüfung nach dem Abheben beendete,", angaben: { ...ABGEHOBEN_ABGEBROCHEN, fehlergrund: "content-guardrail" }, grund: "content-guardrail" },
  { auftrag: "der nach dem Abheben die Höchstdauer erreichte,", angaben: { ...ABGEHOBEN_ABGEBROCHEN, status: "completed", fehlergrund: "max-duration-cap" }, grund: "max-duration-cap" },
  { auftrag: "bei dem nach dem Abheben die Minuten aufgebraucht waren,", angaben: { ...ABGEHOBEN_ABGEBROCHEN, status: "completed", fehlergrund: "budget-exhausted" }, grund: "budget-exhausted" },
  { auftrag: "dessen Ausgang nach dem Abheben nicht mehr zu erfahren war,", angaben: { ...ABGEHOBEN_ABGEBROCHEN, fehlergrund: "result-unknown:poll-timeout" }, grund: "result-unknown" },
  { auftrag: "den der Kunde nach dem Abheben abbrach,", angaben: { ...ABGEHOBEN_ABGEBROCHEN, status: "cancelled" }, grund: "canceled" },
  { auftrag: "der die Höchstdauer erreichte und trotz Zusammenfassung offen lässt, wer dran war,", angaben: { ergebnis: { reached: null }, fehlergrund: "max-duration-cap" }, grund: "max-duration-cap" },
  { auftrag: "der nach dem Abheben mit einer unbekannten Angabe und ohne Zusammenfassung endete,", angaben: { ...ABGEHOBEN_ABGEBROCHEN, fehlergrund: "neue-angabe:invite-999" }, grund: "ohne_zusammenfassung" },
  { auftrag: "der auf einer Mailbox die Höchstdauer erreichte,", angaben: { ...MAILBOX, fehlergrund: "max-duration-cap" }, grund: "mailbox" },
  { auftrag: "bei dem niemand sprach, bis die Höchstdauer erreicht war,", angaben: { ergebnis: { reached: "nobody" }, fehlergrund: "max-duration-cap" }, grund: "niemand" },
];

for (const { auftrag, angaben, grund } of GRUENDE) {
  test(`Ein Auftrag, ${auftrag} zählt unter dem Grund „${grund}“ und unter keinem anderen`, ZEITGRENZE, async (t) => {
    await legeKundenAn(kundennummern(10));
    await jederTelefoniert(kundennummern(10), "auftrag", angaben);

    await hermes.laufAm(MITTWOCH_DANACH);

    assert.deepEqual(await gelingenUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 0 zu 10", `2027-01-04 grund ${grund}: 10 zu 10`));
  });
}

test("Aufträge mit Ergebnis und eingehende Anrufe ohne Ergebnis bekommen keinen Grund", ZEITGRENZE, async (t) => {
  await legeKundenAn(kundennummern(10));
  await jederTelefoniert(kundennummern(10), "ergebnis");
  await jederTelefoniert(kundennummern(10), "eingehend", EINGEHEND_OHNE_ERGEBNIS);

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await gelingenUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 10 zu 10"));
});

test("Ein Auftrag mit Ergebnis bekommt auch dann keinen Grund, wenn das Gespräch an der Höchstdauer endete", ZEITGRENZE, async (t) => {
  await legeKundenAn(kundennummern(10));
  await jederTelefoniert(kundennummern(10), "ergebnis", { fehlergrund: "max-duration-cap" });

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await gelingenUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 10 zu 10"));
});

for (const { betroffene, wo, erwartet } of [
  { betroffene: 9, wo: "weder in der Tabelle noch im Export", erwartet: ["2027-01-04 gesamt gesamt: 12 zu 30"] },
  { betroffene: 10, wo: "mit 20 von allen 32 Aufträgen in der Tabelle und im Export", erwartet: ["2027-01-04 gesamt gesamt: 12 zu 32", "2027-01-04 grund busy: 20 zu 32"] },
]) {
  test(`War bei ${betroffene} von zwölf Kunden je zweimal besetzt, steht dieser Grund ${wo}`, ZEITGRENZE, async (t) => {
    await legeKundenAn(kundennummern(12));
    await jederTelefoniert(kundennummern(12), "ergebnis");
    await jederTelefoniert(kundennummern(betroffene), "besetzt-1", { ...NICHT_ABGEHOBEN, fehlergrund: "busy" });
    await jederTelefoniert(kundennummern(betroffene), "besetzt-2", { ...NICHT_ABGEHOBEN, fehlergrund: "busy" });

    await hermes.laufAm(MITTWOCH_DANACH);

    assert.deepEqual(await gelingenUeberall(t), inTabelleUndExport(...erwartet));
  });
}

test("War bei sechs Kunden besetzt und hob bei fünf anderen niemand ab, stehen beide Gründe zusammen unter „andere“", ZEITGRENZE, async (t) => {
  const kunden = kundennummern(11);
  await legeKundenAn(kunden);
  await jederTelefoniert(kunden.slice(0, 6), "besetzt", { ...NICHT_ABGEHOBEN, fehlergrund: "busy" });
  await jederTelefoniert(kunden.slice(6), "niemand-da", { ...NICHT_ABGEHOBEN, fehlergrund: "no-answer" });

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await gelingenUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 0 zu 11", "2027-01-04 grund andere: 11 zu 11"));
});

test("Aufträge des Betreibers und Diagnoseanrufe ändern das Gelingen nicht", ZEITGRENZE, async (t) => {
  await legeKundenAn(["kunde-echt"]);
  await hermes.legeAnrufAn("anruf-echt", "kunde-echt");
  await hermes.legeAnrufAn("anruf-diagnose", "kunde-echt", { ...MAILBOX, diagnose: true });
  await hermes.legeAnrufAn("anruf-betreiber", BOOTSTRAP_TENANT_ID, MAILBOX);

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await gelingenUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 1 zu 1"));
});

test("Gab es in der Woche nur eingehende Anrufe, hält Hermes 0 zu 0 fest und sendet keinen Wert", ZEITGRENZE, async (t) => {
  await legeKundenAn(["kunde-angerufen"]);
  await hermes.legeAnrufAn("anruf-eingehend", "kunde-angerufen", EINGEHEND);

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await gelingenUeberall(t), { tabelle: ["2027-01-04 gesamt gesamt: 0 zu 0"], export: [] });
});
