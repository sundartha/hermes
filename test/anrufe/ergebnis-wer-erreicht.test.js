import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import {
  MIT_RUECKFRAGEN, ausgehendAusgewertet, eingehendAusgewertet, ergebnisTeile, ergebnisTeileMitPosteingang,
} from "./ergebnis-ueber-werkzeuge.js";
import { GESCHEITERT } from "./gespraech-nach-auflegen.js";
import { ERSTER_ABRUF_NACH_MS, aufgelegt, endstatus, ergebnisDa, starteWelt, verbundenOhneZeilen } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;

const gegenseite = (message) => ({ role: "user", message });
const MENSCH = [gegenseite("Praxis Beispiel, guten Tag."), { role: "agent", message: "Ich melde mich wieder." }];
const MAILBOX = [gegenseite("Im Januar sind wir wieder da, Nachricht nach dem Ton.")];
const NUR_AGENT = [{ role: "agent", message: "Hallo? Ist da jemand?" }];
const ZUSAGE_AUS_ANSAGE = { kind: "agreed", text: "Die Praxis sagt zu.", quote: "Ja" };

let welt;

before(async () => {
  welt = await starteWelt({ env: MIT_RUECKFRAGEN });
}, START);

after(() => welt?.stop());

const erreicht = async (callId) => (await ergebnisTeile(welt, callId)).reached;

for (const { fall, id, zeilen, modell, erwartet } of [
  { fall: "ein Gespräch mit einem Menschen heißt person", id: "call_erreicht_person", zeilen: MENSCH, modell: { reached: "person" }, erwartet: "person" },
  { fall: "nur eine Mailbox heißt mailbox", id: "call_erreicht_mailbox", zeilen: MAILBOX, modell: { reached: "mailbox" }, erwartet: "mailbox" },
  { fall: "ein sprechendes Telefonmenü ohne Person heißt nobody", id: "call_erreicht_telefonmenue", zeilen: [gegenseite("Für Termine drücken Sie die Eins.")], modell: { reached: "nobody" }, erwartet: "nobody" },
  { fall: "hat nur der Agent gesprochen, heißt es nobody, auch wenn das Modell person sagt", id: "call_erreicht_nur_agent", zeilen: NUR_AGENT, modell: { reached: "person" }, erwartet: "nobody" },
  { fall: "liefert die Gegenseite nur leere Zeilen, heißt es nobody, auch wenn das Modell person sagt", id: "call_erreicht_leere_zeile", zeilen: [...NUR_AGENT, gegenseite("  ")], modell: { reached: "person" }, erwartet: "nobody" },
  { fall: "hat nur der Agent gesprochen und das Modell nennt eine Mailbox, bleibt es mailbox", id: "call_erreicht_stumme_mailbox", zeilen: NUR_AGENT, modell: { reached: "mailbox" }, erwartet: "mailbox" },
])
  test(`wer erreicht wurde: ${fall}`, GRENZE, async (t) => {
    await ausgehendAusgewertet(t, welt, { id, zeilen, modell });
    assert.equal(await erreicht(id), erwartet);
  });

for (const { fall, id, modell } of [
  { fall: "fehlt die Angabe", id: "call_erreicht_ohne_angabe", modell: {} },
  { fall: "ist die Angabe unbekannt", id: "call_erreicht_unbekannt", modell: { reached: "voicemail" } },
  { fall: "ist die Angabe kein Text", id: "call_erreicht_kein_text", modell: { reached: ["person"] } },
])
  test(`${fall} in der Modellantwort, bleibt offen, wer erreicht wurde, und die Zusammenfassung ist trotzdem da`, GRENZE, async (t) => {
    await ausgehendAusgewertet(t, welt, { id, zeilen: MENSCH, modell });
    const { reached, summary } = await ergebnisTeile(welt, id);
    assert.deepEqual({ reached, summary }, { reached: null, summary: "Kurz." });
  });

for (const { wer, id } of [{ wer: "mailbox", id: "call_zusage_auf_mailbox" }, { wer: "nobody", id: "call_zusage_im_menue" }])
  test(`eine Zusage aus einer Ansage gilt nicht: Ist ${wer} erreicht, gibt es keine Antwort der Gegenseite`, GRENZE, async (t) => {
    await ausgehendAusgewertet(t, welt, { id, zeilen: MAILBOX, modell: { reached: wer, counterparty_answer: ZUSAGE_AUS_ANSAGE } });
    const { reached, counterparty_answer: antwort } = await ergebnisTeile(welt, id);
    assert.deepEqual({ reached, antwort }, { reached: wer, antwort: null });
  });

test("nimmt bei einem ausgehenden Anruf niemand ab, wurde niemand erreicht", GRENZE, async () => {
  const id = await verbundenOhneZeilen(welt, "call_erreicht_nicht_abgenommen");
  await welt.srv.sql("UPDATE call SET answered_at = NULL, bridged_at = NULL WHERE id = $1", [id]);
  assert.equal(await endstatus(welt, id, { status: "no-answer" }), HTTP_OK);
  assert.equal(await erreicht(id), "nobody");
});

test("ist zu einem nicht abgenommenen Anruf kein Fehlergrund gespeichert, sagt das Ergebnis trotzdem, dass niemand erreicht wurde", GRENZE, async () => {
  const id = await verbundenOhneZeilen(welt, "call_erreicht_ohne_fehlergrund");
  await welt.srv.sql("UPDATE call SET answered_at = NULL, bridged_at = NULL WHERE id = $1", [id]);
  assert.equal(await endstatus(welt, id, { status: "no-answer" }), HTTP_OK);
  await welt.srv.sql("UPDATE call SET failure_reason = NULL WHERE id = $1", [id]);
  assert.equal(await erreicht(id), "nobody");
});

test("wurde abgenommen, aber eine Auswertung ist nicht möglich, bleibt offen, wer erreicht wurde, auch wenn nur die eigene Begrüßung vorliegt", GRENZE, async (t) => {
  const id = "call_erreicht_ohne_auswertung";
  welt.anbieter.gespraechIst(id, GESCHEITERT);
  await aufgelegt(welt, id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, id);
  assert.equal(welt.modell.aufrufe(id).length, 0, "Vorbedingung: es gab keine Auswertung");
  assert.equal(await erreicht(id), null);
});

test("bei einem eingehenden Anruf nennt auch der Posteingang, wer erreicht wurde", GRENZE, async (t) => {
  const id = "call_eingehend_person";
  await eingehendAusgewertet(t, welt, { id, zeilen: MENSCH, modell: { reached: "person" } });
  assert.equal((await ergebnisTeileMitPosteingang(welt, id)).reached, "person");
});

test("ein eingehender Anruf mit Zusammenfassung, aber ohne Ergebnis und ohne Abhebezeit behauptet nicht, dass niemand erreicht wurde", GRENZE, async (t) => {
  const id = "call_eingehend_ohne_abhebezeit";
  await eingehendAusgewertet(t, welt, { id, zeilen: MENSCH, modell: { reached: "person" } });
  await welt.srv.sql("UPDATE call SET answered_at = NULL, result = NULL, menu_only = NULL WHERE id = $1", [id]);
  assert.deepEqual(await ergebnisTeileMitPosteingang(welt, id), { reached: null, counterparty_answer: null, summary: "Kurz." });
});

const ALT = { outcome: "Termin am Dienstag.", commitments: [], counterpartyCommitments: [], openPoints: [], nextSteps: [], facts: [] };
const BESTAETIGT = { confirmed: true, declined: false };
const ABGELEHNT = { confirmed: false, declined: true };

const speichereAltesErgebnis = (id, { ergebnis, menuOnly }) =>
  welt.srv.sql("UPDATE call SET result = $2::jsonb, menu_only = $3 WHERE id = $1", [id, JSON.stringify({ ...ALT, ...ergebnis }), menuOnly]);

const KARTENNUMMER = "4111 1111 1111 1111";

for (const { fall, id, menuOnly = false, ergebnis, reached = "person", antwort = null } of [
  { fall: "Mailbox", id: "call_alt_mailbox", ergebnis: { counterparty: { confirmed: false, declined: false, mailbox: true } }, reached: "mailbox" },
  { fall: "Mailbox trotz Bestätigung", id: "call_alt_mailbox_bestaetigt", ergebnis: { counterparty: { ...BESTAETIGT, mailbox: true } }, reached: "mailbox" },
  { fall: "nur ein Telefonmenü", id: "call_alt_menue", menuOnly: true, ergebnis: {}, reached: "nobody" },
  { fall: "Telefonmenü trotz Bestätigung", id: "call_alt_menue_bestaetigt", menuOnly: true, ergebnis: { counterparty: BESTAETIGT }, reached: "nobody" },
  { fall: "ein Gespräch ohne Urteil", id: "call_alt_gespraech", ergebnis: {} },
  { fall: "unbekannt, wer sprach", id: "call_alt_unbekannt", menuOnly: null, ergebnis: {}, reached: null },
  { fall: "Bestätigung mit Zusage der Gegenseite", id: "call_alt_zugesagt", ergebnis: { counterparty: BESTAETIGT, counterpartyCommitments: ["Hält den Tisch frei."] }, antwort: { kind: "agreed", text: "Hält den Tisch frei." } },
  { fall: "Bestätigung mit zwei Zusagen der Gegenseite", id: "call_alt_zwei_zusagen", ergebnis: { counterparty: BESTAETIGT, counterpartyCommitments: ["Hält den Tisch frei.", "Ruft zurück."] }, antwort: { kind: "agreed", text: "Hält den Tisch frei. Ruft zurück." } },
  { fall: "Bestätigung ohne Zusagenliste", id: "call_alt_nur_bestaetigt", ergebnis: { counterparty: BESTAETIGT }, antwort: { kind: "agreed", text: "Termin am Dienstag." } },
  { fall: "Bestätigung ohne Zusagenliste und ohne Ergebnissatz", id: "call_alt_nur_summary", ergebnis: { counterparty: BESTAETIGT, outcome: null }, antwort: { kind: "agreed", text: "Kurz." } },
  { fall: "Absage", id: "call_alt_abgelehnt", ergebnis: { counterparty: ABGELEHNT, counterpartyCommitments: ["Ruft zurück."] }, antwort: { kind: "declined", text: "Termin am Dienstag." } },
  { fall: "Bestätigung und Absage zugleich", id: "call_alt_beides", ergebnis: { counterparty: { confirmed: true, declined: true } }, antwort: { kind: "declined", text: "Termin am Dienstag." } },
  { fall: "Kartennummer in der Zusage", id: "call_alt_kartennummer", ergebnis: { counterparty: BESTAETIGT, counterpartyCommitments: [`Belastet Karte ${KARTENNUMMER}.`] }, antwort: { kind: "agreed", text: "Belastet Karte ****1111." } },
])
  test(`ein vor der Umstellung gespeichertes Ergebnis erscheint in allen drei Werkzeugen in der neuen Form: ${fall}`, GRENZE, async (t) => {
    await eingehendAusgewertet(t, welt, { id, zeilen: MENSCH, modell: {} });
    await speichereAltesErgebnis(id, { ergebnis, menuOnly });
    const gelesen = await ergebnisTeileMitPosteingang(welt, id);
    assert.deepEqual([gelesen.reached, gelesen.counterparty_answer], [reached, antwort]);
  });

async function ergebnisImDatenexport(callId) {
  const antwort = await abrufMitFrist(`${welt.srv.localUrl}/api/tenant-data/export`);
  assert.equal(antwort.status, HTTP_OK);
  const { calls } = await antwort.json();
  const { result } = calls.find((anruf) => anruf.id === callId);
  return result;
}

test("der Datenexport sagt, dass niemand erreicht wurde, wenn nur der Agent gesprochen hat, auch wenn das Modell person sagt", GRENZE, async (t) => {
  const id = "call_export_nur_agent";
  await ausgehendAusgewertet(t, welt, { id, zeilen: NUR_AGENT, modell: { reached: "person" } });
  assert.equal((await ergebnisImDatenexport(id)).reached, "nobody");
});

test("der Datenexport sagt auch bei einem vor der Umstellung gespeicherten Ergebnis, dass nur ein Telefonmenü und damit niemand erreicht wurde", GRENZE, async (t) => {
  const id = "call_export_alt_menue";
  await ausgehendAusgewertet(t, welt, { id, zeilen: MENSCH, modell: { reached: "person" } });
  await speichereAltesErgebnis(id, { ergebnis: {}, menuOnly: true });
  assert.equal((await ergebnisImDatenexport(id)).reached, "nobody");
});

test("der Datenexport zeigt einen alten Anruf, zu dem nur Zusammenfassung und Ziel gespeichert sind, mit einem Ergebnis in der üblichen Form", GRENZE, async (t) => {
  const id = "call_export_alt_nur_ziel";
  await ausgehendAusgewertet(t, welt, { id, zeilen: MENSCH, modell: { reached: "person" } });
  await welt.srv.sql("UPDATE call SET result = NULL, menu_only = NULL, objective_achieved = 'true' WHERE id = $1", [id]);
  const { reached, counterpartyAnswer, nextSteps } = await ergebnisImDatenexport(id);
  assert.deepEqual({ reached, counterpartyAnswer, nextSteps }, { reached: null, counterpartyAnswer: null, nextSteps: null });
});
