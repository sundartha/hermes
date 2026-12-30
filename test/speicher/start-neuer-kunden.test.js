import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { gesendeteSummen, leitzahl, starteHermesMitExport } from "./kundenkennzahlen-hermes.js";

const ZEITGRENZE = { timeout: 120_000 };
const START = "start";
const VOR_DER_WOCHE = "2026-12-20T10:00:00.000Z";
const ABO_BEGINN = "2027-01-05T10:00:00.000Z";
const AM_TAG_DANACH = "2027-01-06T10:00:00.000Z";
const SECHS_TAGE_23_STUNDEN_DANACH = "2027-01-12T09:00:00.000Z";
const SIEBEN_TAGE_1_STUNDE_DANACH = "2027-01-12T11:00:00.000Z";
const NEUN_TAGE_NACH_WOCHENENDE = "2027-01-20T10:00:00.000Z";

const gespraechUm = (beginn) => ({ beginn, abgehoben: beginn, ende: beginn });
const vergeblichUm = (beginn) => ({ beginn, ende: beginn, status: "failed", abgehoben: null, zusammenfassung: null, ergebnis: null, auswertung: null, fehlergrund: "busy" });
const EINGEHEND = { richtung: "inbound", ergebnis: null };

const hermes = await starteHermesMitExport(after);

beforeEach(() => hermes.leere());

const kundennummern = (von, bis) => Array.from({ length: bis - von + 1 }, (_leer, stelle) => `kunde-${von + stelle}`);

async function legeNeueKundenAn(kunden, { beginn = ABO_BEGINN, nummer = null, anrufe = [] } = {}) {
  for (const kunde of kunden) {
    await hermes.legeKundenAn(kunde, { abo: `sub_${kunde}`, aboZustand: "aktiv" });
    await hermes.kundenmail({ kunde, abo: `sub_${kunde}`, anlass: "vertrag", am: beginn });
    if (nummer) await hermes.legeNummerAn(kunde, nummer);
    for (const [stelle, anruf] of anrufe.entries()) await hermes.legeAnrufAn(`anruf-${stelle}-${kunde}`, kunde, anruf);
  }
}

async function startUeberall(t) {
  return { tabelle: await hermes.festgehalteneSummen(START), export: gesendeteSummen(await hermes.naechsterExport(t), START) };
}

const inTabelleUndExport = (...summen) => ({ tabelle: summen, export: summen });

test("Haben zehn von zwölf neuen Kunden binnen sieben Tagen einen oder mehrere Anrufe mit Ergebnis, hält Hermes 10 zu 12 fest", ZEITGRENZE, async (t) => {
  await legeNeueKundenAn(kundennummern(1, 10), { anrufe: [gespraechUm(AM_TAG_DANACH), gespraechUm(SECHS_TAGE_23_STUNDEN_DANACH)] });
  await legeNeueKundenAn(kundennummern(11, 12));

  await hermes.laufAm(NEUN_TAGE_NACH_WOCHENENDE);

  assert.deepEqual(await startUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 10 zu 12", "2027-01-04 stufe ergebnis: 10 zu 12"));
});

for (const { wann, beginn, zaehlt } of [
  { wann: "sechs Tage und 23 Stunden", beginn: SECHS_TAGE_23_STUNDEN_DANACH, zaehlt: 1 },
  { wann: "sieben Tage und eine Stunde", beginn: SIEBEN_TAGE_1_STUNDE_DANACH, zaehlt: 0 },
]) {
  test(`Ein Ergebnis ${wann} nach Beginn des Abos ergibt ${zaehlt} von 1 neuen Kunden mit Ergebnis`, ZEITGRENZE, async (t) => {
    await legeNeueKundenAn(["kunde-1"], { anrufe: [gespraechUm(beginn)] });

    await hermes.laufAm(NEUN_TAGE_NACH_WOCHENENDE);

    assert.deepEqual(await startUeberall(t), inTabelleUndExport(`2027-01-04 gesamt gesamt: ${zaehlt} zu 1`));
  });
}

const AKTIVE_NUMMER = { angelegt: ABO_BEGINN };

for (const { kunden, angaben, stufe, mitErgebnis = 0 } of [
  { kunden: "ohne Nummer und ohne Anruf", angaben: {}, stufe: "bezahlt" },
  { kunden: "mit einer noch nicht fertig eingerichteten Nummer", angaben: { nummer: { angelegt: ABO_BEGINN, status: "provisioning", beimAnbieter: null } }, stufe: "bezahlt" },
  { kunden: "mit einer gescheiterten Nummer", angaben: { nummer: { angelegt: ABO_BEGINN, status: "failed", beimAnbieter: null } }, stufe: "bezahlt" },
  { kunden: "mit einer gescheiterten Nummer, die am Ende des Abos freigegeben wurde,", angaben: { nummer: { angelegt: ABO_BEGINN, status: "released", beimAnbieter: null } }, stufe: "bezahlt" },
  { kunden: "mit einer erst nach sieben Tagen angelegten Nummer", angaben: { nummer: { angelegt: SIEBEN_TAGE_1_STUNDE_DANACH } }, stufe: "bezahlt" },
  { kunden: "mit aktiver Nummer und ohne Anruf", angaben: { nummer: AKTIVE_NUMMER }, stufe: "nummer_aktiv" },
  { kunden: "mit einer inzwischen wieder abgegebenen Nummer", angaben: { nummer: { angelegt: ABO_BEGINN, status: "released" } }, stufe: "nummer_aktiv" },
  { kunden: "mit aktiver Nummer und einem nicht angenommenen eingehenden Anruf", angaben: { nummer: AKTIVE_NUMMER, anrufe: [{ ...vergeblichUm(AM_TAG_DANACH), richtung: "inbound" }] }, stufe: "nummer_aktiv" },
  { kunden: "mit aktiver Nummer und nur einem Diagnoseanruf", angaben: { nummer: AKTIVE_NUMMER, anrufe: [{ ...gespraechUm(AM_TAG_DANACH), diagnose: true }] }, stufe: "nummer_aktiv" },
  { kunden: "mit aktiver Nummer und einem ersten Auftrag nach sieben Tagen", angaben: { nummer: AKTIVE_NUMMER, anrufe: [vergeblichUm(SIEBEN_TAGE_1_STUNDE_DANACH)] }, stufe: "nummer_aktiv" },
  { kunden: "mit einem Auftrag, bei dem besetzt war,", angaben: { nummer: AKTIVE_NUMMER, anrufe: [vergeblichUm(AM_TAG_DANACH)] }, stufe: "erster_auftrag" },
  { kunden: "mit einem vergeblichen Auftrag und einem Ergebnis erst nach sieben Tagen", angaben: { nummer: AKTIVE_NUMMER, anrufe: [vergeblichUm(AM_TAG_DANACH), gespraechUm(SIEBEN_TAGE_1_STUNDE_DANACH)] }, stufe: "erster_auftrag" },
  { kunden: "mit einem vergeblichen und einem gelungenen Auftrag", angaben: { nummer: AKTIVE_NUMMER, anrufe: [vergeblichUm(AM_TAG_DANACH), gespraechUm(AM_TAG_DANACH)] }, stufe: "ergebnis", mitErgebnis: 10 },
  { kunden: "mit einem eingehenden Ergebnis und ohne eigenen Auftrag", angaben: { nummer: AKTIVE_NUMMER, anrufe: [{ ...gespraechUm(AM_TAG_DANACH), ...EINGEHEND }] }, stufe: "ergebnis", mitErgebnis: 10 },
]) {
  test(`Zehn neue Kunden ${kunden} stehen allein auf der Stufe „${stufe}“`, ZEITGRENZE, async (t) => {
    await legeNeueKundenAn(kundennummern(1, 10), angaben);

    await hermes.laufAm(NEUN_TAGE_NACH_WOCHENENDE);

    assert.deepEqual(await startUeberall(t), inTabelleUndExport(`2027-01-04 gesamt gesamt: ${mitErgebnis} zu 10`, `2027-01-04 stufe ${stufe}: 10 zu 10`));
  });
}

const vertrag = (am, abo = "sub_neu") => ({ anlass: "vertrag", abo, am });
const ende = (am, abo = "sub_neu") => ({ anlass: "abo_ende", abo, am });

for (const { kunde, mails, neu } of [
  { kunde: "Ein Kunde, dessen erstes Abo in der ersten Sekunde der Woche begann,", mails: [vertrag("2027-01-04T00:00:00.000Z")], neu: 1 },
  { kunde: "Ein Kunde, dessen erstes Abo in der letzten Sekunde der Woche begann,", mails: [vertrag("2027-01-10T23:59:59.000Z")], neu: 1 },
  { kunde: "Ein Kunde, dessen erstes Abo in der letzten Sekunde davor begann,", mails: [vertrag("2027-01-03T23:59:59.000Z")], neu: 0 },
  { kunde: "Ein Kunde, dessen erstes Abo in der ersten Sekunde danach begann,", mails: [vertrag("2027-01-11T00:00:00.000Z")], neu: 0 },
  { kunde: "Ein Kunde, der vor der Woche abschloss und in der Woche erstmals zahlte,", mails: [{ ...vertrag(VOR_DER_WOCHE), freigegeben: ABO_BEGINN }], neu: 1 },
  { kunde: "Ein Kunde, der abschloss und nie zahlte,", mails: [{ ...vertrag(ABO_BEGINN), freigegeben: null }], neu: 0 },
  { kunde: "Ein Kunde, der einen früheren Vertrag nie bezahlt hat,", mails: [{ ...vertrag(VOR_DER_WOCHE, "sub_alt"), freigegeben: null }, vertrag(ABO_BEGINN)], neu: 1 },
  { kunde: "Ein Kunde, der sein erstes Abo noch in derselben Woche beendete,", mails: [vertrag(ABO_BEGINN), ende(AM_TAG_DANACH)], neu: 1 },
  { kunde: "Ein Kunde, der in der Woche nacheinander zwei Abos abschloss,", mails: [vertrag(ABO_BEGINN, "sub_alt"), ende(AM_TAG_DANACH, "sub_alt"), vertrag(AM_TAG_DANACH)], neu: 1 },
  { kunde: "Ein Kunde, der früher schon ein Abo mit Vertrag hatte,", mails: [vertrag(VOR_DER_WOCHE, "sub_alt"), ende(VOR_DER_WOCHE, "sub_alt"), vertrag(ABO_BEGINN)], neu: 0 },
  { kunde: "Ein Bestandskunde, von dessen altem Abo nur das Ende vermerkt ist,", mails: [ende(VOR_DER_WOCHE, "sub_alt"), vertrag(ABO_BEGINN)], neu: 0 },
  { kunde: "Ein Bestandskunde, zu dessen laufendem Abo es keinen Vertrag gibt,", mails: [], neu: 0 },
]) {
  test(`${kunde} zählt in der Woche vom 4. bis 10. Januar ${neu ? "als ein neuer Kunde" : "nicht als neuer Kunde"}`, ZEITGRENZE, async () => {
    await legeNeueKundenAn(["kunde-sicher-neu"]);
    await hermes.legeKundenAn("kunde-geprueft", { abo: "sub_neu", aboZustand: "aktiv" });
    for (const mail of mails) await hermes.kundenmail({ kunde: "kunde-geprueft", ...mail });

    await hermes.laufAm("2027-01-18T01:00:00.000Z");

    assert.deepEqual(await hermes.festgehalteneSummen(START), [`2027-01-04 gesamt gesamt: 0 zu ${1 + neu}`], "neue Kunden zusammen mit einem sicher neuen");
  });
}

test("Der Betreiber zählt nie als neuer Kunde, und ohne neue Kunden hält Hermes 0 zu 0 fest und sendet keinen Wert", ZEITGRENZE, async (t) => {
  await hermes.kundenmail({ kunde: BOOTSTRAP_TENANT_ID, abo: "sub_betreiber", anlass: "vertrag", am: ABO_BEGINN });
  await hermes.legeAnrufAn("anruf-betreiber", BOOTSTRAP_TENANT_ID, gespraechUm(AM_TAG_DANACH));

  await hermes.laufAm(NEUN_TAGE_NACH_WOCHENENDE);

  assert.deepEqual(await startUeberall(t), { tabelle: ["2027-01-04 gesamt gesamt: 0 zu 0"], export: [] });
});

for (const { lage, ohneNummer, mitNummer, stufen } of [
  { lage: "Neun neue Kunden auf der Stufe „bezahlt“ erscheinen nicht", ohneNummer: 9, mitNummer: 0, stufen: ["2027-01-04 stufe ergebnis: 10 zu 19"] },
  { lage: "Zehn neue Kunden auf der Stufe „bezahlt“ erscheinen", ohneNummer: 10, mitNummer: 0, stufen: ["2027-01-04 stufe bezahlt: 10 zu 20", "2027-01-04 stufe ergebnis: 10 zu 20"] },
  { lage: "Sechs neue Kunden auf „bezahlt“ und fünf auf „nummer_aktiv“ erscheinen zusammen als „andere“", ohneNummer: 6, mitNummer: 5, stufen: ["2027-01-04 stufe andere: 11 zu 21", "2027-01-04 stufe ergebnis: 10 zu 21"] },
]) {
  test(`${lage} in Tabelle und Export`, ZEITGRENZE, async (t) => {
    await legeNeueKundenAn(kundennummern(1, 10), { anrufe: [gespraechUm(AM_TAG_DANACH)] });
    await legeNeueKundenAn(kundennummern(101, 100 + ohneNummer));
    await legeNeueKundenAn(kundennummern(201, 200 + mitNummer), { nummer: AKTIVE_NUMMER });

    await hermes.laufAm(NEUN_TAGE_NACH_WOCHENENDE);

    assert.deepEqual(await startUeberall(t), inTabelleUndExport(`2027-01-04 gesamt gesamt: 10 zu ${10 + ohneNummer + mitNummer}`, ...stufen));
  });
}

test("Eine Stunde nach dem Wochenende sendet Hermes „Kunden mit Ergebnis“, den Start der neuen Kunden erst sieben Tage nach dem Wochenende", ZEITGRENZE, async (t) => {
  await legeNeueKundenAn(["kunde-1"], { anrufe: [gespraechUm(AM_TAG_DANACH)] });

  await hermes.laufAm("2027-01-11T01:00:00.000Z");
  const nachEinerStunde = await hermes.naechsterExport(t);
  await hermes.laufAm("2027-01-18T00:00:00.000Z");
  const nachSiebenTagen = await hermes.naechsterExport(t);

  assert.deepEqual(
    [nachEinerStunde, nachSiebenTagen].map((export_) => ({ kundenMitErgebnis: leitzahl(export_, "2027-01-04"), start: gesendeteSummen(export_, START) })),
    [
      { kundenMitErgebnis: { mitErgebnis: [1], zahlende: [1] }, start: [] },
      { kundenMitErgebnis: { mitErgebnis: [1], zahlende: [1] }, start: ["2027-01-04 gesamt gesamt: 1 zu 1"] },
    ],
  );
});

async function startNachLaufAm(zeitpunkt) {
  await hermes.laufAm(zeitpunkt);
  return hermes.festgehalteneSummen(START);
}

for (const { lage, offenerAnruf, zuFrueh, soweit, stunden } of [
  { lage: "Sind alle Anrufe ausgewertet", offenerAnruf: null, zuFrueh: "2027-01-17T23:59:00.000Z", soweit: "2027-01-18T00:00:00.000Z", stunden: 168 },
  { lage: "Wartet ein Anruf aus den sieben Tagen nach dem Wochenende noch auf seine Auswertung", offenerAnruf: "2027-01-17T09:00:00.000Z", zuFrueh: "2027-01-19T22:59:00.000Z", soweit: "2027-01-19T23:00:00.000Z", stunden: 215 },
  { lage: "Ist nur ein Anruf offen, der später als sieben Tage nach dem Wochenende begann", offenerAnruf: "2027-01-18T00:30:00.000Z", zuFrueh: "2027-01-17T23:59:00.000Z", soweit: "2027-01-18T01:00:00.000Z", stunden: 169 },
]) {
  test(`${lage}, steht der Start der neuen Kunden beim Lauf ${stunden} Stunden nach dem Wochenende fest und bei einem zu frühen noch nicht`, ZEITGRENZE, async () => {
    await legeNeueKundenAn(["kunde-1"], { beginn: "2027-01-10T10:00:00.000Z" });
    if (offenerAnruf) await hermes.legeAnrufAn("anruf-offen", "kunde-1", { ...gespraechUm(offenerAnruf), zusammenfassung: null, auswertung: "offen" });

    assert.deepEqual(
      { zuFrueh: await startNachLaufAm(zuFrueh), soweit: await startNachLaufAm(soweit) },
      { zuFrueh: [], soweit: ["2027-01-04 gesamt gesamt: 0 zu 1"] },
    );
  });
}
