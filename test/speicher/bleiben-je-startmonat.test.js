import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { gesendeteSummen, starteHermesMitExport } from "./kundenkennzahlen-hermes.js";

const ZEITGRENZE = { timeout: 120_000 };
const BLEIBEN = "bleiben";
const IM_JANUAR = "2027-01-12T10:00:00.000Z";
const IM_FEBRUAR = "2027-02-10T10:00:00.000Z";
const IM_MAERZ = "2027-03-10T10:00:00.000Z";
const ANFANG_MAERZ = "2027-03-03T10:00:00.000Z";
const ANFANG_APRIL = "2027-04-03T10:00:00.000Z";

const hermes = await starteHermesMitExport(after, { RETENTION_DAYS: "30" });

beforeEach(() => hermes.leere());

const kundennummern = (von, bis) => Array.from({ length: bis - von + 1 }, (_leer, stelle) => `kunde-${von + stelle}`);

async function legeNeueKundenAn(kunden, beginn) {
  for (const kunde of kunden) {
    await hermes.legeKundenAn(kunde, { abo: `sub_${kunde}`, aboZustand: "aktiv" });
    await hermes.kundenmail({ kunde, abo: `sub_${kunde}`, anlass: "vertrag", am: beginn });
  }
}

async function telefonieren(kunden, ...zeitpunkte) {
  for (const kunde of kunden) for (const am of zeitpunkte) await hermes.legeBuchungAn(kunde, { am });
}

const festgehalten = () => hermes.festgehalteneSummen(BLEIBEN);
const gesendet = async (t) => gesendeteSummen(await hermes.naechsterExport(t), BLEIBEN);

test("Von zwölf neuen Kunden aus dem Januar telefonieren zehn im Februar und elf im März: Hermes sendet 10 von 12 und 11 von 12, auch wenn kein Anruf mehr gespeichert ist", ZEITGRENZE, async (t) => {
  await legeNeueKundenAn(kundennummern(1, 12), IM_JANUAR);
  await telefonieren(kundennummern(1, 10), IM_FEBRUAR);
  await telefonieren(kundennummern(2, 12), IM_MAERZ);

  await hermes.laufAm(ANFANG_APRIL);

  assert.deepEqual(await gesendet(t), ["2027-02-01 startmonat 2027-01: 10 zu 12", "2027-03-01 startmonat 2027-01: 11 zu 12"]);
});

test("Wer gekündigt hat oder gelöscht wurde, zählt weiter zu den Kunden seines Startmonats", ZEITGRENZE, async (t) => {
  await legeNeueKundenAn(kundennummern(1, 12), IM_JANUAR);
  await telefonieren(kundennummern(1, 10), IM_FEBRUAR);
  await hermes.sql("UPDATE tenant SET abo_zustand = 'beendet' WHERE id = 'kunde-11'");
  await hermes.kundenmail({ kunde: "kunde-11", abo: "sub_kunde-11", anlass: "abo_ende", am: "2027-01-25T10:00:00.000Z" });
  await hermes.sql("DELETE FROM tenant WHERE id = 'kunde-12'");

  await hermes.laufAm(ANFANG_MAERZ);

  assert.deepEqual(await gesendet(t), ["2027-02-01 startmonat 2027-01: 10 zu 12"]);
});

for (const { buchungen, was, telefoniert } of [
  { was: "einem Gespräch in der ersten Millisekunde des Februars", buchungen: [{ am: "2027-02-01T00:00:00.000Z" }], telefoniert: 1 },
  { was: "einem Gespräch in der letzten Millisekunde des Februars", buchungen: [{ am: "2027-02-28T23:59:59.999Z" }], telefoniert: 1 },
  { was: "einem Gespräch in der letzten Millisekunde des Januars", buchungen: [{ am: "2027-01-31T23:59:59.999Z" }], telefoniert: 0 },
  { was: "einem Gespräch in der ersten Millisekunde des März", buchungen: [{ am: "2027-03-01T00:00:00.000Z" }], telefoniert: 0 },
  { was: "drei Gesprächen im Februar", buchungen: [{ am: "2027-02-03T10:00:00.000Z" }, { am: "2027-02-04T10:00:00.000Z" }, { am: "2027-02-05T10:00:00.000Z" }], telefoniert: 1 },
  { was: "nur der Monatsmiete für die Nummer", buchungen: [{ am: IM_FEBRUAR, art: "number_month" }], telefoniert: 0 },
]) {
  test(`Ein Kunde aus dem Januar mit ${was} zählt im Februar ${telefoniert ? "einmal" : "nicht"} als einer, der noch telefoniert`, ZEITGRENZE, async () => {
    await legeNeueKundenAn(["kunde-1"], IM_JANUAR);
    for (const buchung of buchungen) await hermes.legeBuchungAn("kunde-1", buchung);

    await hermes.laufAm(ANFANG_MAERZ);

    assert.deepEqual(await festgehalten(), [`2027-02-01 gesamt gesamt: ${telefoniert} zu 1`]);
  });
}

const vertrag = (am) => ({ anlass: "vertrag", abo: "sub_neu", am });

for (const { kunde, mails, imJanuar } of [
  { kunde: "Ein Kunde, dessen erstes Abo in der ersten Sekunde des Januars begann,", mails: [vertrag("2027-01-01T00:00:00.000Z")], imJanuar: 1 },
  { kunde: "Ein Kunde, dessen erstes Abo in der letzten Sekunde des Januars begann,", mails: [vertrag("2027-01-31T23:59:59.000Z")], imJanuar: 1 },
  { kunde: "Ein Kunde, dessen erstes Abo in der letzten Sekunde des Dezembers begann,", mails: [vertrag("2026-12-31T23:59:59.000Z")], imJanuar: 0 },
  { kunde: "Ein Kunde, dessen erstes Abo in der ersten Sekunde des Februars begann,", mails: [vertrag("2027-02-01T00:00:00.000Z")], imJanuar: 0 },
  { kunde: "Ein Bestandskunde, der im Januar ein neues Abo begann,", mails: [{ anlass: "abo_ende", abo: "sub_alt", am: "2026-12-20T10:00:00.000Z" }, vertrag(IM_JANUAR)], imJanuar: 0 },
]) {
  test(`${kunde} zählt ${imJanuar ? "zum" : "nicht zum"} Startmonat Januar`, ZEITGRENZE, async () => {
    await legeNeueKundenAn(["kunde-sicher-januar"], IM_JANUAR);
    await hermes.legeKundenAn("kunde-geprueft", { abo: "sub_neu", aboZustand: "aktiv" });
    for (const mail of mails) await hermes.kundenmail({ kunde: "kunde-geprueft", ...mail });

    await hermes.laufAm(ANFANG_MAERZ);

    assert.deepEqual(await festgehalten(), [`2027-02-01 gesamt gesamt: 0 zu ${1 + imJanuar}`], "Kunden des Startmonats Januar zusammen mit einem sicheren");
  });
}

test("Der Betreiber zählt nie mit, und ohne neue Kunden hält Hermes 0 zu 0 fest und sendet keinen Wert", ZEITGRENZE, async (t) => {
  await hermes.kundenmail({ kunde: BOOTSTRAP_TENANT_ID, abo: "sub_betreiber", anlass: "vertrag", am: IM_JANUAR });
  await hermes.legeBuchungAn(BOOTSTRAP_TENANT_ID, { am: IM_FEBRUAR });

  await hermes.laufAm(ANFANG_MAERZ);

  assert.deepEqual({ tabelle: await festgehalten(), export: await gesendet(t) }, { tabelle: ["2027-02-01 gesamt gesamt: 0 zu 0"], export: [] });
});

test("Ein Startmonat mit neun Kunden erscheint weder in der Tabelle noch im Export", ZEITGRENZE, async (t) => {
  await legeNeueKundenAn(kundennummern(1, 9), IM_JANUAR);
  await telefonieren(kundennummern(1, 9), IM_FEBRUAR);

  await hermes.laufAm(ANFANG_MAERZ);

  assert.deepEqual({ tabelle: await festgehalten(), export: await gesendet(t) }, { tabelle: ["2027-02-01 gesamt gesamt: 9 zu 9"], export: [] });
});

test("Ein Startmonat mit zehn Kunden erscheint auch dann, wenn nur noch drei von ihnen telefonieren", ZEITGRENZE, async (t) => {
  await legeNeueKundenAn(kundennummern(1, 10), IM_JANUAR);
  await telefonieren(kundennummern(1, 3), IM_FEBRUAR);

  await hermes.laufAm(ANFANG_MAERZ);

  assert.deepEqual(await gesendet(t), ["2027-02-01 startmonat 2027-01: 3 zu 10"]);
});

test("Zwei Startmonate mit neun und acht Kunden stehen zusammen als „andere“ in der Tabelle und fehlen im Export", ZEITGRENZE, async (t) => {
  await legeNeueKundenAn(kundennummern(1, 9), IM_JANUAR);
  await legeNeueKundenAn(kundennummern(101, 108), IM_FEBRUAR);
  await telefonieren(kundennummern(1, 4), IM_MAERZ);
  await telefonieren(kundennummern(101, 103), IM_MAERZ);

  await hermes.laufAm(ANFANG_APRIL);

  assert.deepEqual(
    { tabelle: await festgehalten(), export: await gesendet(t) },
    { tabelle: ["2027-02-01 gesamt gesamt: 0 zu 9", "2027-03-01 gesamt gesamt: 7 zu 17", "2027-03-01 startmonat andere: 7 zu 17"], export: [] },
  );
});

test("Nach acht Startmonaten sendet Hermes nur die letzten sechs, März bis August, mit allen Monaten danach", ZEITGRENZE, async (t) => {
  for (const monat of [1, 2, 3, 4, 5, 6, 7, 8]) await legeNeueKundenAn(kundennummern(monat * 100, monat * 100 + 9), `2027-0${monat}-12T10:00:00.000Z`);

  await hermes.laufAm("2027-10-03T10:00:00.000Z");

  assert.deepEqual(await gesendet(t), [
    "2027-04-01 startmonat 2027-03: 0 zu 10",
    "2027-05-01 startmonat 2027-03: 0 zu 10",
    "2027-05-01 startmonat 2027-04: 0 zu 10",
    "2027-06-01 startmonat 2027-03: 0 zu 10",
    "2027-06-01 startmonat 2027-04: 0 zu 10",
    "2027-06-01 startmonat 2027-05: 0 zu 10",
    "2027-07-01 startmonat 2027-03: 0 zu 10",
    "2027-07-01 startmonat 2027-04: 0 zu 10",
    "2027-07-01 startmonat 2027-05: 0 zu 10",
    "2027-07-01 startmonat 2027-06: 0 zu 10",
    "2027-08-01 startmonat 2027-03: 0 zu 10",
    "2027-08-01 startmonat 2027-04: 0 zu 10",
    "2027-08-01 startmonat 2027-05: 0 zu 10",
    "2027-08-01 startmonat 2027-06: 0 zu 10",
    "2027-08-01 startmonat 2027-07: 0 zu 10",
    "2027-09-01 startmonat 2027-03: 0 zu 10",
    "2027-09-01 startmonat 2027-04: 0 zu 10",
    "2027-09-01 startmonat 2027-05: 0 zu 10",
    "2027-09-01 startmonat 2027-06: 0 zu 10",
    "2027-09-01 startmonat 2027-07: 0 zu 10",
    "2027-09-01 startmonat 2027-08: 0 zu 10",
  ]);
});

test("War Hermes von März bis Juli aus, holt es trotz 30 Tagen Aufbewahrung der Anrufe jeden Monat nach, und der schon festgehaltene Februar bleibt, wie er war", ZEITGRENZE, async () => {
  await legeNeueKundenAn(["kunde-1", "kunde-2"], IM_JANUAR);
  await telefonieren(["kunde-1"], IM_FEBRUAR, IM_MAERZ, "2027-05-10T10:00:00.000Z");
  await hermes.laufAm(ANFANG_MAERZ);
  await telefonieren(["kunde-2"], IM_FEBRUAR, IM_MAERZ);

  await hermes.laufAm("2027-07-03T10:00:00.000Z");
  await hermes.laufAm("2027-07-03T11:00:00.000Z");

  assert.deepEqual(await festgehalten(), [
    "2027-02-01 gesamt gesamt: 1 zu 2",
    "2027-03-01 gesamt gesamt: 2 zu 2",
    "2027-04-01 gesamt gesamt: 0 zu 2",
    "2027-05-01 gesamt gesamt: 1 zu 2",
    "2027-06-01 gesamt gesamt: 0 zu 2",
  ]);
});

async function bleibenNachLaufAm(zeitpunkt) {
  await hermes.laufAm(zeitpunkt);
  return festgehalten();
}

const LAUFENDER_ANRUF = { status: "active", beginn: "2027-02-28T23:50:00.000Z", abgehoben: "2027-02-28T23:50:10.000Z", ende: null, zusammenfassung: null, ergebnis: null, auswertung: null };

for (const { lage, anrufe, zuFrueh, soweit, dauer } of [
  { lage: "Ist jeder Anruf aus dem Februar beendet", anrufe: [], zuFrueh: "2027-03-01T00:59:00.000Z", soweit: "2027-03-01T01:00:00.000Z", dauer: "eine Stunde" },
  { lage: "Läuft ein Anruf aus dem Februar noch, dessen Minuten noch nicht gebucht sind", anrufe: [LAUFENDER_ANRUF], zuFrueh: "2027-03-02T22:59:00.000Z", soweit: "2027-03-02T23:00:00.000Z", dauer: "47 Stunden" },
]) {
  test(`${lage}, steht der Februar beim Lauf ${dauer} nach dem Monatsende fest und bei einem zu frühen noch nicht`, ZEITGRENZE, async () => {
    await legeNeueKundenAn(["kunde-1"], IM_JANUAR);
    for (const anruf of anrufe) await hermes.legeAnrufAn("anruf-laeuft", "kunde-1", anruf);

    assert.deepEqual(
      { zuFrueh: await bleibenNachLaufAm(zuFrueh), soweit: await bleibenNachLaufAm(soweit) },
      { zuFrueh: [], soweit: ["2027-02-01 gesamt gesamt: 0 zu 1"] },
    );
  });
}
