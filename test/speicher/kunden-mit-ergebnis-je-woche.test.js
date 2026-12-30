import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { anmeldungenHeute, merkmaleVon, punkteVon } from "../gemeinsam/tageszahlen-export.js";
import { leitzahl, MIT_ERGEBNIS, starteHermesMitExport, ZAHLENDE } from "./kundenkennzahlen-hermes.js";

const ZEITGRENZE = { timeout: 120_000 };
const WOCHE = "2027-01-04";
const FOLGEWOCHE = "2027-01-11";
const MITTWOCH_DANACH = "2027-01-13T10:00:00.000Z";
const MITTWOCH_NACH_DER_FOLGEWOCHE = "2027-01-20T10:00:00.000Z";
const KEIN_WERT = { mitErgebnis: [], zahlende: [] };

const hermes = await starteHermesMitExport(after);

beforeEach(() => hermes.leere());

const festgehalteneWochen = async () =>
  (await hermes.sql("SELECT zeitraum::text AS woche, zaehler::int AS zaehler, nenner::int AS nenner FROM kundenkennzahl WHERE kennzahl = 'kunden_mit_ergebnis' ORDER BY zeitraum")).rows;

test("Zahlen vier Kunden und hatten zwei davon in der Woche einen Anruf mit Ergebnis, sendet Hermes für die Woche 2 von 4, auch wenn ein nicht zahlender Kunde ein Ergebnis hatte", ZEITGRENZE, async (t) => {
  await hermes.legeZahlendenKundenAn("kunde-ergebnis-a");
  await hermes.legeZahlendenKundenAn("kunde-ergebnis-b");
  await hermes.legeZahlendenKundenAn("kunde-mailbox");
  await hermes.legeZahlendenKundenAn("kunde-ohne-anruf");
  await hermes.legeKundenAn("kunde-ohne-abo");
  await hermes.legeAnrufAn("anruf-a1", "kunde-ergebnis-a");
  await hermes.legeAnrufAn("anruf-a2", "kunde-ergebnis-a");
  await hermes.legeAnrufAn("anruf-b", "kunde-ergebnis-b");
  await hermes.legeAnrufAn("anruf-mailbox", "kunde-mailbox", { ergebnis: { reached: "mailbox" } });
  await hermes.legeAnrufAn("anruf-ohne-abo", "kunde-ohne-abo");

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(leitzahl(await hermes.naechsterExport(t), WOCHE), { mitErgebnis: [2], zahlende: [4] });
});

const NICHT_ABGEHOBEN = { abgehoben: null, zusammenfassung: null, ergebnis: null, auswertung: null };
const ANRUFE = [
  { anruf: "Ein ausgehender Anruf, bei dem ein Mensch zusagt,", angaben: { ergebnis: { reached: "person", counterpartyAnswer: { kind: "agreed", text: "Ja" } } }, zaehlt: 1 },
  { anruf: "Ein ausgehender Anruf, bei dem ein Mensch absagt,", angaben: { ergebnis: { reached: "person", counterpartyAnswer: { kind: "declined", text: "Nein" } } }, zaehlt: 1 },
  { anruf: "Ein ausgehender Anruf auf eine Mailbox", angaben: { ergebnis: { reached: "mailbox" } }, zaehlt: 0 },
  { anruf: "Ein ausgehender Anruf, bei dem niemand spricht,", angaben: { ergebnis: { reached: "nobody" } }, zaehlt: 0 },
  { anruf: "Ein ausgehender Anruf, den niemand annimmt,", angaben: NICHT_ABGEHOBEN, zaehlt: 0 },
  { anruf: "Ein ausgehender Anruf mit einem Menschen, aber ohne Zusammenfassung,", angaben: { zusammenfassung: null }, zaehlt: 0 },
  { anruf: "Ein ausgehender Anruf mit leerer Zusammenfassung", angaben: { zusammenfassung: "" }, zaehlt: 0 },
  { anruf: "Ein ausgehender Anruf, bei dem unklar ist, wer dran war,", angaben: { ergebnis: { reached: null } }, zaehlt: 0 },
  { anruf: "Ein angenommener eingehender Anruf mit Zusammenfassung", angaben: { richtung: "inbound", ergebnis: null }, zaehlt: 1 },
  { anruf: "Ein angenommener eingehender Anruf ohne Zusammenfassung", angaben: { richtung: "inbound", ergebnis: null, zusammenfassung: null }, zaehlt: 0 },
];

for (const { anruf, angaben, zaehlt } of ANRUFE) {
  test(`${anruf} ergibt für den einzigen zahlenden Kunden ${zaehlt} von 1`, ZEITGRENZE, async (t) => {
    await hermes.legeZahlendenKundenAn("kunde-einzeln");
    await hermes.legeAnrufAn("anruf-einzeln", "kunde-einzeln", angaben);

    await hermes.laufAm(MITTWOCH_DANACH);

    assert.deepEqual(leitzahl(await hermes.naechsterExport(t), WOCHE), { mitErgebnis: [zaehlt], zahlende: [1] });
  });
}

const WOCHENGRENZE = [
  { wann: "am Sonntag um 23:59:59 UTC", beginn: "2027-01-10T23:59:59.000Z", ende: "2027-01-11T00:02:00.000Z", endendeWoche: 1, neueWoche: 0 },
  { wann: "am Montag um 00:00:00 UTC", beginn: "2027-01-11T00:00:00.000Z", ende: "2027-01-11T00:02:00.000Z", endendeWoche: 0, neueWoche: 1 },
];

for (const { wann, beginn, ende, endendeWoche, neueWoche } of WOCHENGRENZE) {
  test(`Ein Anruf ${wann} zählt in der endenden Woche ${endendeWoche}-mal und in der neuen ${neueWoche}-mal`, ZEITGRENZE, async (t) => {
    await hermes.legeZahlendenKundenAn("kunde-nachts");
    await hermes.legeAnrufAn("anruf-nachts", "kunde-nachts", { beginn, abgehoben: ende, ende });

    await hermes.laufAm(MITTWOCH_DANACH);
    const endende = leitzahl(await hermes.naechsterExport(t), WOCHE);
    await hermes.laufAm(MITTWOCH_NACH_DER_FOLGEWOCHE);
    const neue = leitzahl(await hermes.naechsterExport(t), FOLGEWOCHE);

    assert.deepEqual({ endende, neue }, { endende: { mitErgebnis: [endendeWoche], zahlende: [1] }, neue: { mitErgebnis: [neueWoche], zahlende: [1] } });
  });
}

const NICHT_AUSGEWERTET = { zusammenfassung: null, ergebnis: null };
const OFFENE_ANRUFE = [
  { anruf: "Läuft ein Anruf der Woche noch", angaben: { ...NICHT_AUSGEWERTET, status: "active", ende: null, auswertung: null } },
  { anruf: "Wartet ein Anruf der Woche noch auf seine Auswertung", angaben: { ...NICHT_AUSGEWERTET, auswertung: "offen" } },
];
const FERTIG_AUSGEWERTET_SQL = `UPDATE call SET status = 'completed', ended_at = '2027-01-11T00:30:00.000Z', summary = 'Der Termin steht.',
  result = '{"reached":"person"}'::jsonb, auswertung = 'fertig' WHERE id = 'anruf-offen'`;

for (const { anruf, angaben } of OFFENE_ANRUFE) {
  test(`${anruf}, hält Hermes die Woche erst fest, wenn sein Ergebnis da ist`, ZEITGRENZE, async (t) => {
    await hermes.legeZahlendenKundenAn("kunde-offen");
    await hermes.legeAnrufAn("anruf-offen", "kunde-offen", { ...angaben, beginn: "2027-01-10T23:50:00.000Z", abgehoben: "2027-01-10T23:50:10.000Z" });

    await hermes.laufAm("2027-01-11T01:00:00.000Z");
    const solangeOffen = leitzahl(await hermes.naechsterExport(t), WOCHE);
    await hermes.sql(FERTIG_AUSGEWERTET_SQL);
    await hermes.laufAm("2027-01-11T02:00:00.000Z");
    const danach = leitzahl(await hermes.naechsterExport(t), WOCHE);

    assert.deepEqual({ solangeOffen, danach }, { solangeOffen: KEIN_WERT, danach: { mitErgebnis: [1], zahlende: [1] } });
  });
}

test("Ein laufender Anruf aus der neuen Woche hält die beendete Woche nicht auf", ZEITGRENZE, async (t) => {
  await hermes.legeZahlendenKundenAn("kunde-neue-woche");
  await hermes.legeAnrufAn("anruf-laeuft", "kunde-neue-woche", { ...NICHT_AUSGEWERTET, status: "active", beginn: "2027-01-11T00:50:00.000Z", abgehoben: "2027-01-11T00:50:10.000Z", ende: null, auswertung: null });

  await hermes.laufAm("2027-01-11T01:00:00.000Z");

  assert.deepEqual(leitzahl(await hermes.naechsterExport(t), WOCHE), { mitErgebnis: [0], zahlende: [1] });
});

test("Kündigt danach ein Kunde und werden seine Anrufe gelöscht, sendet Hermes für die Woche auch nach einem weiteren Lauf dieselben Werte, und sie steht einmal da", ZEITGRENZE, async (t) => {
  await hermes.legeZahlendenKundenAn("kunde-bleibt");
  await hermes.legeZahlendenKundenAn("kunde-kuendigt");
  await hermes.legeAnrufAn("anruf-kuendigt", "kunde-kuendigt");
  await hermes.laufAm(MITTWOCH_DANACH);
  assert.deepEqual(leitzahl(await hermes.naechsterExport(t), WOCHE), { mitErgebnis: [1], zahlende: [2] }, "vor der Kündigung");

  await hermes.sql("DELETE FROM call WHERE tenant_id = 'kunde-kuendigt'");
  await hermes.sql("UPDATE tenant SET abo_zustand = 'beendet' WHERE id = 'kunde-kuendigt'");
  await hermes.kundenmail({ kunde: "kunde-kuendigt", abo: "sub_kunde-kuendigt", anlass: "abo_ende", am: "2027-01-08T10:00:00.000Z" });
  await hermes.laufAm("2027-01-13T11:00:00.000Z");

  assert.deepEqual(leitzahl(await hermes.naechsterExport(t), WOCHE), { mitErgebnis: [1], zahlende: [2] }, "nach der Kündigung");
  assert.deepEqual(await festgehalteneWochen(), [{ woche: WOCHE, zaehler: 1, nenner: 2 }]);
});

test("Ohne Kunden hält Hermes die Woche mit 0 von 0 fest und sendet dafür keinen Wert, die Anmeldungen des Tages kommen trotzdem an", ZEITGRENZE, async (t) => {
  await hermes.laufAm(MITTWOCH_DANACH);

  const export_ = await hermes.naechsterExport(t);

  assert.deepEqual(await festgehalteneWochen(), [{ woche: WOCHE, zaehler: 0, nenner: 0 }]);
  assert.deepEqual({ leitzahl: leitzahl(export_, WOCHE), anmeldungen: anmeldungenHeute(export_) }, { leitzahl: KEIN_WERT, anmeldungen: [0] });
});

test("Der Betreiber zählt nicht als Kunde, und ein Diagnoseanruf ist kein Ergebnis", ZEITGRENZE, async (t) => {
  await hermes.legeZahlendenKundenAn("kunde-diagnose");
  await hermes.legeAnrufAn("anruf-diagnose", "kunde-diagnose", { diagnose: true });
  await hermes.kundenmail({ kunde: BOOTSTRAP_TENANT_ID, abo: "sub_betreiber", anlass: "vertrag", am: "2027-01-02T10:00:00.000Z" });
  await hermes.legeAnrufAn("anruf-betreiber", BOOTSTRAP_TENANT_ID);

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(leitzahl(await hermes.naechsterExport(t), WOCHE), { mitErgebnis: [0], zahlende: [1] });
});

for (const { wann, zeitpunkt } of [
  { wann: "am 06.01.2027, obwohl die Woche ab dem 28.12.2026 vorbei ist", zeitpunkt: "2027-01-06T10:00:00.000Z" },
  { wann: "am 10.01.2027 um 23:59 Uhr (UTC), solange die erste Woche noch läuft", zeitpunkt: "2027-01-10T23:59:00.000Z" },
]) {
  test(`Hermes hält noch keine Woche fest ${wann}`, ZEITGRENZE, async () => {
    await hermes.legeZahlendenKundenAn("kunde-frueh");
    await hermes.legeAnrufAn("anruf-frueh", "kunde-frueh", { beginn: "2026-12-30T10:00:00.000Z", abgehoben: "2026-12-30T10:00:10.000Z", ende: "2026-12-30T10:02:00.000Z" });

    await hermes.laufAm(zeitpunkt);

    assert.deepEqual(await festgehalteneWochen(), []);
  });
}

const DREIZEHN_WOCHEN = [
  "2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25", "2027-02-01", "2027-02-08", "2027-02-15",
  "2027-02-22", "2027-03-01", "2027-03-08", "2027-03-15", "2027-03-22", "2027-03-29",
];

test("Sind 13 Wochen festgehalten, sendet Hermes nur die letzten 12, und die älteste bleibt gespeichert", ZEITGRENZE, async (t) => {
  await hermes.legeZahlendenKundenAn("kunde-treu");
  await hermes.laufAm("2027-04-07T10:00:00.000Z");

  const export_ = await hermes.naechsterExport(t);

  assert.deepEqual((await festgehalteneWochen()).map(({ woche }) => woche), DREIZEHN_WOCHEN, "festgehaltene Wochen");
  const gesendet = [MIT_ERGEBNIS, ZAHLENDE].map((name) => punkteVon(export_, name).map((punkt) => merkmaleVon(punkt).zeitraum).toSorted());
  assert.deepEqual(gesendet, [DREIZEHN_WOCHEN.slice(1), DREIZEHN_WOCHEN.slice(1)], "gesendete Wochen je Messwert");
});

test("Weder die festgehaltenen Zeilen noch der Export nennen Kunde, Abo, Nummer oder Gesprächsinhalt", ZEITGRENZE, async (t) => {
  await hermes.legeZahlendenKundenAn("kunde-geheim");
  await hermes.legeAnrufAn("anruf-geheim", "kunde-geheim", { nummer: "+4915198765432", zusammenfassung: "Zahnarzt am Dienstag" });
  await hermes.laufAm(MITTWOCH_DANACH);

  const export_ = await hermes.naechsterExport(t);
  const { rows: zeilen } = await hermes.sql("SELECT * FROM kundenkennzahl");

  assert.deepEqual(leitzahl(export_, WOCHE), { mitErgebnis: [1], zahlende: [1] }, "der Kunde ist mitgezählt");
  assert.deepEqual(
    [MIT_ERGEBNIS, ZAHLENDE].map((name) => [...new Set(punkteVon(export_, name).flatMap((punkt) => Object.keys(merkmaleVon(punkt))))].toSorted()),
    [["auspraegung", "kennzahl", "merkmal", "zeitraum"], ["auspraegung", "kennzahl", "merkmal", "zeitraum"]],
    "Merkmale je Messwert",
  );
  const text = JSON.stringify({ zeilen, export_ });
  assert.deepEqual(["kunde-geheim", "anruf-geheim", "4915198765432", "Zahnarzt"].filter((geheim) => text.includes(geheim)), [], "Kundendaten in Tabelle oder Export");
});
