import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ergebnisAnsicht, ergebnisAusBestand } from "../../src/begriffe/call-result.ts";
import { gegenseitenUrteil } from "../../src/elevenlabs/llm/gegenseiten-urteil.ts";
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
const ALT = { outcome: "Termin am Dienstag.", commitments: [], counterpartyCommitments: [], openPoints: [], nextSteps: [], facts: [] };
const NUR_AGENT = [{ role: "agent", message: "Hallo? Ist da jemand?" }];

const AGENT_ZEILE = { role: "agent", text: "Hallo? Ist da jemand?" };
const GESPRAECH = [{ role: "caller", text: "Praxis Beispiel, guten Tag." }, AGENT_ZEILE];

for (const { fall, modell, zeilen, erreicht } of [
  { fall: "ein Gespräch mit einem Menschen", modell: "person", zeilen: GESPRAECH, erreicht: "person" },
  { fall: "nur eine Mailbox", modell: "mailbox", zeilen: GESPRAECH, erreicht: "mailbox" },
  { fall: "ein sprechendes Telefonmenü ohne Person", modell: "nobody", zeilen: GESPRAECH, erreicht: "nobody" },
  { fall: "nur der Agent hat gesprochen, das Modell sagt trotzdem person", modell: "person", zeilen: [AGENT_ZEILE], erreicht: "nobody" },
  { fall: "die Gegenseite liefert nur leere Zeilen, das Modell sagt trotzdem person", modell: "person", zeilen: [AGENT_ZEILE, { role: "caller", text: "  " }], erreicht: "nobody" },
  { fall: "nur der Agent hat gesprochen, das Modell nennt eine Mailbox", modell: "mailbox", zeilen: [AGENT_ZEILE], erreicht: "mailbox" },
  { fall: "das Modell macht keine Angabe", modell: undefined, zeilen: GESPRAECH, erreicht: null },
  { fall: "das Modell nennt etwas Unbekanntes", modell: "voicemail", zeilen: GESPRAECH, erreicht: null },
  { fall: "die Angabe des Modells ist kein Text", modell: ["person"], zeilen: GESPRAECH, erreicht: null },
])
  test(`Wer erreicht wurde: ${fall}, das heißt ${erreicht}`, () => {
    assert.equal(gegenseitenUrteil({ reached: modell }, zeilen).reached, erreicht);
  });

for (const { fall, anruf, erreicht } of [
  { fall: "ausgehend, beendet und nie abgenommen: niemand, auch ohne gespeicherten Fehlergrund", anruf: { direction: "outbound", status: "failed", answeredAt: null }, erreicht: "nobody" },
  { fall: "ausgehend und noch nicht beendet: offen", anruf: { direction: "outbound", status: "active", answeredAt: null }, erreicht: null },
  { fall: "ausgehend, abgenommen, ohne Ergebnis: offen", anruf: { direction: "outbound", status: "completed", answeredAt: "2026-12-08T10:00:00.000Z" }, erreicht: null },
  { fall: "eingehend ohne Abhebezeit und ohne Ergebnis: offen", anruf: { direction: "inbound", status: "completed", answeredAt: null, summary: "Kurz." }, erreicht: null },
])
  test(`Ohne Urteil über die Gegenseite, ${fall}`, () => {
    assert.equal(ergebnisAnsicht(anruf).reached, erreicht);
  });

const BESTAETIGT = { confirmed: true, declined: false };
const ABGELEHNT = { confirmed: false, declined: true };

for (const { fall, nurMenue = false, ergebnis, erreicht = "person", antwort = null } of [
  { fall: "Mailbox", ergebnis: { counterparty: { confirmed: false, declined: false, mailbox: true } }, erreicht: "mailbox" },
  { fall: "Mailbox trotz Bestätigung", ergebnis: { counterparty: { ...BESTAETIGT, mailbox: true } }, erreicht: "mailbox" },
  { fall: "nur ein Telefonmenü", nurMenue: true, ergebnis: {}, erreicht: "nobody" },
  { fall: "Telefonmenü trotz Bestätigung", nurMenue: true, ergebnis: { counterparty: BESTAETIGT }, erreicht: "nobody" },
  { fall: "ein Gespräch ohne Urteil", ergebnis: {} },
  { fall: "unbekannt, wer sprach", nurMenue: null, ergebnis: {}, erreicht: null },
  { fall: "Bestätigung mit Zusage der Gegenseite", ergebnis: { counterparty: BESTAETIGT, counterpartyCommitments: ["Hält den Tisch frei."] }, antwort: { kind: "agreed", text: "Hält den Tisch frei." } },
  { fall: "Bestätigung mit zwei Zusagen der Gegenseite", ergebnis: { counterparty: BESTAETIGT, counterpartyCommitments: ["Hält den Tisch frei.", "Ruft zurück."] }, antwort: { kind: "agreed", text: "Hält den Tisch frei. Ruft zurück." } },
  { fall: "Bestätigung ohne Zusagenliste", ergebnis: { counterparty: BESTAETIGT }, antwort: { kind: "agreed", text: "Termin am Dienstag." } },
  { fall: "Bestätigung ohne Zusagenliste und ohne Ergebnissatz", ergebnis: { counterparty: BESTAETIGT, outcome: null }, antwort: { kind: "agreed", text: "Kurz." } },
  { fall: "Absage", ergebnis: { counterparty: ABGELEHNT, counterpartyCommitments: ["Ruft zurück."] }, antwort: { kind: "declined", text: "Termin am Dienstag." } },
  { fall: "Bestätigung und Absage zugleich", ergebnis: { counterparty: { confirmed: true, declined: true } }, antwort: { kind: "declined", text: "Termin am Dienstag." } },
])
  test(`Ein vor der Umstellung gespeichertes Ergebnis erscheint in der neuen Form: ${fall}`, () => {
    const { reached, counterpartyAnswer } = ergebnisAusBestand({ result: { ...ALT, ...ergebnis }, summary: "Kurz.", menu_only: nurMenue, objective_achieved: null });
    assert.deepEqual({ reached, counterpartyAnswer }, { reached: erreicht, counterpartyAnswer: antwort });
  });

let welt;

before(async () => {
  welt = await starteWelt({ env: MIT_RUECKFRAGEN });
}, START);

after(() => welt?.stop());

const erreicht = async (callId) => (await ergebnisTeile(welt, callId)).reached;

test("nach einem Gespräch mit einem Menschen sagen alle Werkzeuge, dass eine Person erreicht wurde, und nennen die Zusammenfassung", GRENZE, async (t) => {
  const id = "call_erreicht_person";
  await ausgehendAusgewertet(t, welt, { id, zeilen: MENSCH, modell: { reached: "person" } });
  assert.deepEqual(await ergebnisTeile(welt, id), { reached: "person", counterparty_answer: null, summary: "Kurz." });
});

test("hat nur der Agent gesprochen, wurde niemand erreicht, auch wenn das Modell person sagt", GRENZE, async (t) => {
  const id = "call_erreicht_nur_agent";
  await ausgehendAusgewertet(t, welt, { id, zeilen: NUR_AGENT, modell: { reached: "person" } });
  assert.equal(await erreicht(id), "nobody");
});

test("nimmt bei einem ausgehenden Anruf niemand ab, wurde niemand erreicht", GRENZE, async () => {
  const id = await verbundenOhneZeilen(welt, "call_erreicht_nicht_abgenommen");
  await welt.srv.sql("UPDATE call SET answered_at = NULL, bridged_at = NULL WHERE id = $1", [id]);
  assert.equal(await endstatus(welt, id, { status: "no-answer" }), HTTP_OK);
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

const speichereAltesErgebnis = (id, { ergebnis, menuOnly }) =>
  welt.srv.sql("UPDATE call SET result = $2::jsonb, menu_only = $3 WHERE id = $1", [id, JSON.stringify({ ...ALT, ...ergebnis }), menuOnly]);

test("ein vor der Umstellung gespeichertes Ergebnis erscheint in allen Werkzeugen in der neuen Form, eine Kartennummer darin nur maskiert", GRENZE, async (t) => {
  const id = "call_alt_kartennummer";
  await eingehendAusgewertet(t, welt, { id, zeilen: MENSCH, modell: {} });
  await speichereAltesErgebnis(id, { ergebnis: { counterparty: BESTAETIGT, counterpartyCommitments: ["Belastet Karte 4111 1111 1111 1111."] }, menuOnly: false });
  const { reached, counterparty_answer: antwort } = await ergebnisTeileMitPosteingang(welt, id);
  assert.deepEqual({ reached, antwort }, { reached: "person", antwort: { kind: "agreed", text: "Belastet Karte ****1111." } });
});

async function ergebnisImDatenexport(callId) {
  const antwort = await abrufMitFrist(`${welt.srv.localUrl}/api/tenant-data/export`);
  assert.equal(antwort.status, HTTP_OK);
  const { calls } = await antwort.json();
  const { result } = calls.find((anruf) => anruf.id === callId);
  return result;
}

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
