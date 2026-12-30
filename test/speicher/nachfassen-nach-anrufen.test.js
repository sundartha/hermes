import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { gesendeteSummen, leitzahl, starteHermesMitExport } from "./kundenkennzahlen-hermes.js";

const ZEITGRENZE = { timeout: 120_000 };
const NACHFASSEN = "nachfassen";
const MITTWOCH_DANACH = "2027-01-13T10:00:00.000Z";
const MITTWOCH_NACH_DER_FOLGEWOCHE = "2027-01-20T10:00:00.000Z";
const ZAHNARZT = "+4915112345678";
const WERKSTATT = "+4915187654321";
const MAILBOX = { ergebnis: { reached: "mailbox" } };
const EINGEHEND = { richtung: "inbound", ergebnis: null };

const gespraech = (beginn, ende) => ({ beginn, abgehoben: beginn, ende, nummer: ZAHNARZT });
const vergeblichUm = (beginn) => ({ beginn, ende: beginn, nummer: ZAHNARZT, status: "failed", abgehoben: null, zusammenfassung: null, ergebnis: null, auswertung: null, fehlergrund: "busy" });
const ERSTER_ANRUF = gespraech("2027-01-06T10:00:00.000Z", "2027-01-06T11:30:00.000Z");

const hermes = await starteHermesMitExport(after);

beforeEach(async () => {
  await hermes.leere();
  await hermes.legeKundenAn("kunde-a");
  await hermes.legeKundenAn("kunde-b");
});

async function nachfassenUeberall(t) {
  return { tabelle: await hermes.festgehalteneSummen(NACHFASSEN), export: gesendeteSummen(await hermes.naechsterExport(t), NACHFASSEN) };
}

const inTabelleUndExport = (...summen) => ({ tabelle: summen, export: summen });

const ZWEITE_ANRUFE = [
  { zweiter: "Ein Auftrag an dieselbe Nummer 23 Stunden nach dem Ende des ersten Gesprächs", angaben: vergeblichUm("2027-01-07T10:30:00.000Z"), zaehlt: 1 },
  { zweiter: "Ein Auftrag an dieselbe Nummer genau 24 Stunden nach dem Ende des ersten Gesprächs", angaben: vergeblichUm("2027-01-07T11:30:00.000Z"), zaehlt: 1 },
  { zweiter: "Ein Auftrag an dieselbe Nummer 25 Stunden nach dem Ende des ersten Gesprächs", angaben: vergeblichUm("2027-01-07T12:30:00.000Z"), zaehlt: 0 },
  { zweiter: "Ein Auftrag an dieselbe Nummer, während das erste Gespräch noch läuft,", angaben: vergeblichUm("2027-01-06T11:00:00.000Z"), zaehlt: 0 },
  { zweiter: "Ein Auftrag an eine andere Nummer eine Stunde später", angaben: { ...vergeblichUm("2027-01-06T12:30:00.000Z"), nummer: WERKSTATT }, zaehlt: 0 },
  { zweiter: "Der Auftrag eines anderen Kunden an dieselbe Nummer eine Stunde später", kunde: "kunde-b", angaben: vergeblichUm("2027-01-06T12:30:00.000Z"), zaehlt: 0 },
  { zweiter: "Ein eingehender Anruf auf derselben Nummer eine Stunde später", angaben: { ...vergeblichUm("2027-01-06T12:30:00.000Z"), richtung: "inbound" }, zaehlt: 0 },
  { zweiter: "Ein Diagnoseanruf an dieselbe Nummer eine Stunde später", angaben: { ...vergeblichUm("2027-01-06T12:30:00.000Z"), diagnose: true }, zaehlt: 0 },
];

for (const { zweiter, kunde = "kunde-a", angaben, zaehlt } of ZWEITE_ANRUFE) {
  test(`${zweiter} ergibt ${zaehlt} von 1 Anrufen, nach denen erneut angerufen wurde`, ZEITGRENZE, async (t) => {
    await hermes.legeAnrufAn("anruf-erster", "kunde-a", ERSTER_ANRUF);
    await hermes.legeAnrufAn("anruf-zweiter", kunde, angaben);

    await hermes.laufAm(MITTWOCH_DANACH);

    assert.deepEqual(await nachfassenUeberall(t), inTabelleUndExport(`2027-01-04 gesamt gesamt: ${zaehlt} zu 1`));
  });
}

test("Zwei weitere Aufträge binnen 24 Stunden nach demselben Anruf zählen für ihn einmal", ZEITGRENZE, async (t) => {
  await hermes.legeAnrufAn("anruf-erster", "kunde-a", ERSTER_ANRUF);
  await hermes.legeAnrufAn("anruf-zweiter", "kunde-a", vergeblichUm("2027-01-06T12:30:00.000Z"));
  await hermes.legeAnrufAn("anruf-dritter", "kunde-a", vergeblichUm("2027-01-06T13:30:00.000Z"));

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await nachfassenUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 1 zu 1"));
});

test("Hat auch der zweite Anruf ein Ergebnis, zählen beide als Anruf mit Ergebnis, erneut angerufen wurde aber nur nach dem ersten", ZEITGRENZE, async (t) => {
  await hermes.legeAnrufAn("anruf-erster", "kunde-a", ERSTER_ANRUF);
  await hermes.legeAnrufAn("anruf-zweiter", "kunde-a", gespraech("2027-01-06T12:30:00.000Z", "2027-01-06T12:32:00.000Z"));

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await nachfassenUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 1 zu 2"));
});

test("Anrufe auf eine Mailbox, eingehende Anrufe, Diagnoseanrufe und Anrufe des Betreibers zählen nicht als Anruf, nach dem erneut angerufen wurde", ZEITGRENZE, async (t) => {
  await hermes.legeAnrufAn("anruf-echt", "kunde-a", { ...ERSTER_ANRUF, nummer: WERKSTATT });
  await hermes.legeAnrufAn("anruf-mailbox", "kunde-a", { ...ERSTER_ANRUF, ...MAILBOX });
  await hermes.legeAnrufAn("anruf-eingehend", "kunde-a", { ...ERSTER_ANRUF, ...EINGEHEND });
  await hermes.legeAnrufAn("anruf-diagnose", "kunde-a", { ...ERSTER_ANRUF, diagnose: true });
  await hermes.legeAnrufAn("anruf-danach", "kunde-a", vergeblichUm("2027-01-06T12:30:00.000Z"));
  await hermes.legeAnrufAn("betreiber-erster", BOOTSTRAP_TENANT_ID, ERSTER_ANRUF);
  await hermes.legeAnrufAn("betreiber-zweiter", BOOTSTRAP_TENANT_ID, vergeblichUm("2027-01-06T12:30:00.000Z"));

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(await nachfassenUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 0 zu 1"));
});

test("Ruft der Kunde am Montag dieselbe Nummer wie am Sonntagabend an, zählt das in der Woche des ersten Anrufs und nicht in der neuen", ZEITGRENZE, async (t) => {
  await hermes.legeAnrufAn("anruf-sonntag", "kunde-a", gespraech("2027-01-10T20:00:00.000Z", "2027-01-10T20:02:00.000Z"));
  await hermes.legeAnrufAn("anruf-montag", "kunde-a", vergeblichUm("2027-01-11T10:00:00.000Z"));

  await hermes.laufAm(MITTWOCH_NACH_DER_FOLGEWOCHE);

  assert.deepEqual(await nachfassenUeberall(t), {
    tabelle: ["2027-01-04 gesamt gesamt: 1 zu 1", "2027-01-11 gesamt gesamt: 0 zu 0"],
    export: ["2027-01-04 gesamt gesamt: 1 zu 1"],
  });
});

test("Endet ein Gespräch von Sonntagnacht erst am Montag um 01:59 Uhr (UTC), zählt auch ein Auftrag am Dienstag um 01:30 Uhr noch als erneuter Anruf", ZEITGRENZE, async (t) => {
  await hermes.legeAnrufAn("anruf-nachts", "kunde-a", gespraech("2027-01-10T23:59:00.000Z", "2027-01-11T01:59:00.000Z"));
  await hermes.legeAnrufAn("anruf-dienstag", "kunde-a", vergeblichUm("2027-01-12T01:30:00.000Z"));

  await hermes.laufAm("2027-01-12T02:00:00.000Z");

  assert.deepEqual(await nachfassenUeberall(t), inTabelleUndExport("2027-01-04 gesamt gesamt: 1 zu 1"));
});

async function nachfassenNachLaufAm(zeitpunkt) {
  await hermes.laufAm(zeitpunkt);
  return hermes.festgehalteneSummen(NACHFASSEN);
}

test("Eine Stunde nach dem Wochenende sendet Hermes „Kunden mit Ergebnis“, das Nachfassen aber noch nicht", ZEITGRENZE, async (t) => {
  await hermes.legeZahlendenKundenAn("kunde-zahlend");
  await hermes.legeAnrufAn("anruf-erster", "kunde-zahlend", ERSTER_ANRUF);

  await hermes.laufAm("2027-01-11T01:00:00.000Z");
  const nachEinerStunde = await hermes.naechsterExport(t);
  await hermes.laufAm("2027-01-12T02:00:00.000Z");
  const nach26Stunden = await hermes.naechsterExport(t);

  assert.deepEqual(
    [nachEinerStunde, nach26Stunden].map((export_) => ({ kundenMitErgebnis: leitzahl(export_, "2027-01-04"), nachfassen: gesendeteSummen(export_, NACHFASSEN) })),
    [
      { kundenMitErgebnis: { mitErgebnis: [1], zahlende: [1] }, nachfassen: [] },
      { kundenMitErgebnis: { mitErgebnis: [1], zahlende: [1] }, nachfassen: ["2027-01-04 gesamt gesamt: 0 zu 1"] },
    ],
  );
});

const WARTEZEITEN = [
  { lage: "Ist kein Anruf mehr offen", auswertung: "fertig", zuFrueh: "2027-01-12T01:59:00.000Z", soweit: "2027-01-12T02:00:00.000Z", stunden: 26 },
  { lage: "Wartet noch ein Anruf der Woche auf seine Auswertung", auswertung: "offen", zuFrueh: "2027-01-12T22:59:00.000Z", soweit: "2027-01-12T23:00:00.000Z", stunden: 47 },
];

for (const { lage, auswertung, zuFrueh, soweit, stunden } of WARTEZEITEN) {
  test(`${lage}, hält Hermes das Nachfassen ${stunden} Stunden nach dem Wochenende fest und keine Minute früher`, ZEITGRENZE, async () => {
    await hermes.legeAnrufAn("anruf-erster", "kunde-a", ERSTER_ANRUF);
    await hermes.legeAnrufAn("anruf-mailbox", "kunde-b", { ...MAILBOX, auswertung });

    assert.deepEqual(
      { zuFrueh: await nachfassenNachLaufAm(zuFrueh), soweit: await nachfassenNachLaufAm(soweit) },
      { zuFrueh: [], soweit: ["2027-01-04 gesamt gesamt: 0 zu 1"] },
    );
  });
}
