import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { preislisteSaat } from "../gemeinsam/preisliste-saat.js";
import { gesendeteSummen, starteHermesMitExport } from "./kundenkennzahlen-hermes.js";

const ZEITGRENZE = { timeout: 120_000 };
const ANRUFE = "anrufe";
const MITTWOCH_DANACH = "2027-01-13T10:00:00.000Z";
const MAILBOX = { ergebnis: { reached: "mailbox" } };
const EINGEHEND = { richtung: "inbound", ergebnis: null };
const EINGEHEND_NICHT_ANGENOMMEN = { ...EINGEHEND, abgehoben: null, zusammenfassung: null };

const hermes = await starteHermesMitExport(after);

beforeEach(() => hermes.leere());

const kundennummern = (von, bis) => Array.from({ length: bis - von + 1 }, (_leer, stelle) => `kunde-${von + stelle}`);
const ZEHN_KUNDEN = kundennummern(1, 10);
const ZEHN_ANDERE_KUNDEN = kundennummern(11, 20);

async function legeKundenAn(kunden, angaben) {
  for (const kunde of kunden) await hermes.legeKundenAn(kunde, angaben);
}

async function jederTelefoniert(kunden, name, angaben) {
  for (const kunde of kunden) await hermes.legeAnrufAn(`${name}-${kunde}`, kunde, angaben);
}

async function anrufeUeberall(t) {
  return { tabelle: await hermes.festgehalteneSummen(ANRUFE), export: gesendeteSummen(await hermes.naechsterExport(t), ANRUFE) };
}

async function anrufeNach(t, merkmal) {
  const { tabelle, export: gesendet } = await anrufeUeberall(t);
  const nurMerkmal = (summen) => summen.filter((summe) => summe.startsWith(`2027-01-04 ${merkmal} `));
  return { tabelle: nurMerkmal(tabelle), export: nurMerkmal(gesendet) };
}

const inTabelleUndExport = (...summen) => ({ tabelle: summen, export: summen });

test("Haben drei von fünf ein- und ausgehenden Anrufen ein Ergebnis, hält Hermes 3 zu 5 fest, Diagnoseanrufe und der Betreiber zählen nicht mit", ZEITGRENZE, async (t) => {
  await legeKundenAn(["kunde-a", "kunde-b"]);
  await jederTelefoniert(["kunde-a", "kunde-b"], "ergebnis");
  await hermes.legeAnrufAn("mailbox", "kunde-a", MAILBOX);
  await hermes.legeAnrufAn("eingehend", "kunde-a", EINGEHEND);
  await hermes.legeAnrufAn("eingehend-nicht-angenommen", "kunde-b", EINGEHEND_NICHT_ANGENOMMEN);
  await hermes.legeAnrufAn("diagnose", "kunde-a", { diagnose: true });
  await hermes.legeAnrufAn("betreiber", BOOTSTRAP_TENANT_ID);

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await anrufeUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 3 zu 5"));
});

test("Gab es in der Woche keinen Anruf, hält Hermes 0 zu 0 fest und sendet keinen Wert", ZEITGRENZE, async (t) => {
  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await anrufeUeberall(t), { tabelle: ["2027-01-04 gesamt gesamt: 0 zu 0"], export: [] });
});

test("Nach Richtung steht je Richtung, wie viele ihrer Anrufe ein Ergebnis haben", ZEITGRENZE, async (t) => {
  await legeKundenAn(ZEHN_KUNDEN);
  await jederTelefoniert(ZEHN_KUNDEN, "ausgehend");
  await jederTelefoniert(ZEHN_KUNDEN, "ausgehend-mailbox", MAILBOX);
  await jederTelefoniert(ZEHN_KUNDEN, "eingehend", EINGEHEND);

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await anrufeNach(t, "richtung"), inTabelleUndExport("2027-01-04 richtung inbound: 10 zu 10", "2027-01-04 richtung outbound: 10 zu 20"));
});

test("Nach Sprache steht je Sprache des Gesprächs, wie viele ihrer Anrufe ein Ergebnis haben", ZEITGRENZE, async (t) => {
  await legeKundenAn(ZEHN_KUNDEN);
  await jederTelefoniert(ZEHN_KUNDEN, "deutsch", { sprache: "de" });
  await jederTelefoniert(ZEHN_KUNDEN, "deutsch-mailbox", { sprache: "de", ...MAILBOX });
  await jederTelefoniert(ZEHN_KUNDEN, "englisch", { sprache: "en" });

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await anrufeNach(t, "sprache"), inTabelleUndExport("2027-01-04 sprache de: 10 zu 20", "2027-01-04 sprache en: 10 zu 10"));
});

test("Nach Tarif steht je Tarif des Kunden, wie viele Anrufe ein Ergebnis haben, Kunden ohne Tarif stehen unter „unbekannt“", ZEITGRENZE, async (t) => {
  const kundenOhneTarif = kundennummern(21, 30);
  await legeKundenAn(ZEHN_KUNDEN, { tarif: "starter" });
  await legeKundenAn(ZEHN_ANDERE_KUNDEN, { tarif: "plus" });
  await legeKundenAn(kundenOhneTarif, { tarif: null });
  await jederTelefoniert([...ZEHN_KUNDEN, ...ZEHN_ANDERE_KUNDEN, ...kundenOhneTarif], "ergebnis");
  await jederTelefoniert(ZEHN_KUNDEN, "mailbox", MAILBOX);

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(
    await anrufeNach(t, "tarif"),
    inTabelleUndExport("2027-01-04 tarif plus: 10 zu 10", "2027-01-04 tarif starter: 10 zu 20", "2027-01-04 tarif unbekannt: 10 zu 10"),
  );
});

for (const { kunden, zeitzone, beginn, stunde } of [
  { kunden: "in New York", zeitzone: "America/New_York", beginn: "2027-01-06T08:30:00.000Z", stunde: "03" },
  { kunden: "ohne Zeitzone", zeitzone: null, beginn: "2027-01-06T08:30:00.000Z", stunde: "09" },
  { kunden: "in Berlin", zeitzone: "Europe/Berlin", beginn: "2027-01-06T23:30:00.000Z", stunde: "00" },
]) {
  test(`Ein Anruf im Januar mit Beginn ${beginn} (UTC) zählt bei Kunden ${kunden} unter der Stunde ${stunde}`, ZEITGRENZE, async (t) => {
    await legeKundenAn(ZEHN_KUNDEN, { zeitzone });
    await jederTelefoniert(ZEHN_KUNDEN, "anruf", { beginn });

    await hermes.laufAm(MITTWOCH_DANACH);

    assert.deepEqual(await anrufeNach(t, "stunde"), inTabelleUndExport(`2027-01-04 stunde ${stunde}: 10 zu 10`));
  });
}

const PREISE = [
  { land: "US", zielvorwahl: "1", mikroUsd: 10_000 },
  { land: "CA", zielvorwahl: "1204", mikroUsd: 10_000 },
  { land: "IT", zielvorwahl: "39", mikroUsd: 10_000 },
  { land: "IT", zielvorwahl: "39333", mikroUsd: 250_100 },
  { land: "IT", zielvorwahl: "39333", herkunft: ["44"], mikroUsd: 30_100 },
  { land: "FR", zielvorwahl: "33", mikroUsd: 10_000 },
];
const PREIS_NUR_FUER_EINE_NUMMER_SQL = `INSERT INTO telnyx_preis (land, zielvorwahl, herkunft, mikro_usd, genau) VALUES ('MC', '33612345678', '{}', 10000, true)`;

async function speicherePreisliste() {
  for (const { text, werte } of preislisteSaat(PREISE)) await hermes.sql(text, werte);
  await hermes.sql(PREIS_NUR_FUER_EINE_NUMMER_SQL);
}

for (const { ziel, nummer, land } of [
  { ziel: "eine Nummer mit zwei Preisen für dieselbe Vorwahl", nummer: "+393331234567", land: "IT" },
  { ziel: "eine Nummer, für die nur die kurze Vorwahl passt,", nummer: "+14155550100", land: "US" },
  { ziel: "eine Nummer, für die eine längere Vorwahl eines anderen Landes passt,", nummer: "+12045550100", land: "CA" },
  { ziel: "eine Nummer mit eigenem Preis in der Preisliste", nummer: "+33612345678", land: "FR" },
  { ziel: "eine Nummer, deren Vorwahl nicht in der Preisliste steht,", nummer: "+4915112345678", land: "unbekannt" },
]) {
  test(`Zehn Anrufe an ${ziel} zählen je einmal unter dem Zielland „${land}“`, ZEITGRENZE, async (t) => {
    await speicherePreisliste();
    await legeKundenAn(ZEHN_KUNDEN);
    await jederTelefoniert(ZEHN_KUNDEN, "anruf", { nummer });

    await hermes.laufAm(MITTWOCH_DANACH);

    assert.deepEqual(await anrufeNach(t, "zielland"), inTabelleUndExport(`2027-01-04 zielland ${land}: 10 zu 10`));
  });
}

test("Eingehende Anrufe haben kein Zielland", ZEITGRENZE, async (t) => {
  await speicherePreisliste();
  await legeKundenAn(ZEHN_KUNDEN);
  await jederTelefoniert(ZEHN_KUNDEN, "ausgehend", { nummer: "+393331234567" });
  await jederTelefoniert(ZEHN_KUNDEN, "eingehend", { ...EINGEHEND, nummer: "+14155550100" });

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await anrufeNach(t, "zielland"), inTabelleUndExport("2027-01-04 zielland IT: 10 zu 10"));
});

const rueckfrage = (nummer) => ({ id: `rueckfrage-${nummer}`, seq: nummer, questions: ["Passt auch 15 Uhr?"], status: "answered" });

test("Anrufe mit null, einer und zwei Rückfragen stehen unter 0, 1 und 2", ZEITGRENZE, async (t) => {
  await legeKundenAn(ZEHN_KUNDEN);
  await jederTelefoniert(ZEHN_KUNDEN, "nie-gefragt", { rueckfragen: null });
  await jederTelefoniert(ZEHN_KUNDEN, "leere-liste", { rueckfragen: [], ...MAILBOX });
  await jederTelefoniert(ZEHN_KUNDEN, "eine", { rueckfragen: [rueckfrage(0)] });
  await jederTelefoniert(ZEHN_KUNDEN, "zwei", { rueckfragen: [rueckfrage(0), rueckfrage(1)] });

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(
    await anrufeNach(t, "rueckfragen"),
    inTabelleUndExport("2027-01-04 rueckfragen 0: 10 zu 20", "2027-01-04 rueckfragen 1: 10 zu 10", "2027-01-04 rueckfragen 2: 10 zu 10"),
  );
});

test("Telefonieren sechs Kunden auf Französisch und fünf andere auf Italienisch, stehen beide Sprachen zusammen unter „andere“", ZEITGRENZE, async (t) => {
  await legeKundenAn(kundennummern(1, 11));
  await jederTelefoniert(kundennummern(1, 6), "franzoesisch", { sprache: "fr" });
  await jederTelefoniert(kundennummern(7, 11), "italienisch", { sprache: "it" });

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await anrufeNach(t, "sprache"), inTabelleUndExport("2027-01-04 sprache andere: 11 zu 11"));
});

test("Telefonieren neun von zwölf Kunden je zweimal auf Französisch, steht diese Sprache weder in der Tabelle noch im Export", ZEITGRENZE, async (t) => {
  await legeKundenAn(kundennummern(1, 12));
  await jederTelefoniert(kundennummern(1, 12), "deutsch", { sprache: "de" });
  await jederTelefoniert(kundennummern(1, 9), "franzoesisch-1", { sprache: "fr" });
  await jederTelefoniert(kundennummern(1, 9), "franzoesisch-2", { sprache: "fr" });

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await anrufeNach(t, "sprache"), inTabelleUndExport("2027-01-04 sprache de: 12 zu 12"));
});
