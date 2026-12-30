import assert from "node:assert/strict";

import { mcpPost, readToolResult, toolCall } from "../helpers.js";
import { FERTIG } from "./gespraech-nach-auflegen.js";
import { ERSTER_ABRUF_NACH_MS, aufgelegt, eingehendAufgelegt, ergebnisDa, warte } from "./welt-nach-auflegen.js";

export const MIT_RUECKFRAGEN = Object.freeze({ CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true" });

export const gespraechMit = (zeilen) => (callId) => {
  const { status, rumpf } = FERTIG(callId);
  const [begruessung] = rumpf.transcript;
  return { status, rumpf: { ...rumpf, transcript: [begruessung, ...zeilen] } };
};

export async function antwortVon({ srv }, name, argumente) {
  const antwort = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall(name, argumente)));
  assert.notEqual(antwort.isError, true, `${name}: ${JSON.stringify(antwort)}`);
  return antwort;
}

export async function eintragImPosteingang(welt, callId) {
  const { structuredContent } = await antwortVon(welt, "check_inbox", { include_seen: true, language: "de" });
  return structuredContent.entries.find((eintrag) => eintrag.call_id === callId);
}

function bereiteVor(welt, { id, zeilen, modell }) {
  welt.anbieter.gespraechIst(id, gespraechMit(zeilen));
  welt.modell.antworteMit(id, JSON.stringify({ summary: "Kurz.", next_steps: [], objective_achieved: true, ...modell }));
}

export async function ausgehendAusgewertet(t, welt, anruf) {
  bereiteVor(welt, anruf);
  await aufgelegt(welt, anruf.id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, anruf.id);
  assert.equal(welt.modell.aufrufe(anruf.id).length, 1, "Vorbedingung: das Modell hat den Anruf bewertet");
}

export async function eingehendAusgewertet(t, welt, anruf) {
  bereiteVor(welt, anruf);
  await eingehendAufgelegt(welt, anruf.id);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, anruf.id);
  await warte(t, welt, { worauf: `${anruf.id} steht im Posteingang`, bis: () => eintragImPosteingang(welt, anruf.id) });
}

export const ERGEBNIS_FELDER = Object.freeze(["result_summary", "result_pending", "reached", "counterparty_answer", "next_steps", "no_next_steps"]);

export function ergebnisFelder(ort, ansicht) {
  assert.deepEqual(ERGEBNIS_FELDER.filter((feld) => !(feld in ansicht)), [], `${ort} nennt nicht alle Felder des Ergebnisses`);
  return Object.fromEntries(ERGEBNIS_FELDER.map((feld) => [feld, ansicht[feld]]));
}

export function eintragInListe({ structuredContent }, callId) {
  const eintrag = structuredContent.calls.find(({ id }) => id === callId);
  assert.ok(eintrag, `list_calls nennt den Anruf ${callId}`);
  return eintrag;
}

export function zeileZu({ content: [{ text }] }, callId) {
  const zeilen = text.split("\n").filter((zeile) => zeile.startsWith(`[${callId}]`));
  assert.equal(zeilen.length, 1, `der Text nennt den Anruf ${callId} in genau einer Zeile: ${text}`);
  return zeilen[0];
}

export async function ergebnisUeberall(welt, callId) {
  const ergebnis = await antwortVon(welt, "get_call_result", { call_id: callId, language: "de" });
  const ende = await antwortVon(welt, "await_call_event", { call_id: callId, language: "de" });
  assert.equal(ende.structuredContent.event, "done", "Vorbedingung: der Anruf ist beendet");
  const liste = await antwortVon(welt, "list_calls", { language: "de" });
  const erwartet = ergebnisFelder("get_call_result", ergebnis.structuredContent);
  for (const [ort, ansicht] of Object.entries({
    "get_call_result (Text)": JSON.parse(ergebnis.content[0].text),
    await_call_event: ende.structuredContent,
    "await_call_event (Text)": JSON.parse(ende.content[0].text),
    list_calls: eintragInListe(liste, callId),
  })) {
    assert.deepEqual(ergebnisFelder(ort, ansicht), erwartet, `${ort} sagt dasselbe wie get_call_result`);
  }
  return erwartet;
}

const teile = ({ reached, counterparty_answer }) => ({ reached, counterparty_answer });

export async function ergebnisTeile(welt, callId) {
  const ergebnis = await ergebnisUeberall(welt, callId);
  return { ...teile(ergebnis), summary: ergebnis.result_summary };
}

export async function erwarteGleichImPosteingang(welt, callId) {
  const { structuredContent } = await antwortVon(welt, "get_call_result", { call_id: callId, language: "de" });
  const eintrag = await eintragImPosteingang(welt, callId);
  assert.deepEqual(ergebnisFelder("check_inbox", eintrag), ergebnisFelder("get_call_result", structuredContent), "check_inbox sagt dasselbe wie get_call_result");
}

export async function ergebnisTeileMitPosteingang(welt, callId) {
  const ergebnis = await ergebnisTeile(welt, callId);
  await erwarteGleichImPosteingang(welt, callId);
  return ergebnis;
}
