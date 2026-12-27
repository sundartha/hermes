import assert from "node:assert/strict";

import { mcpPost, readToolResult, toolCall } from "../helpers.js";
import { FERTIG } from "./gespraech-nach-auflegen.js";
import { aufgelegt, eingehendAufgelegt, ergebnisDa, warte } from "./welt-nach-auflegen.js";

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
  const { structuredContent } = await antwortVon(welt, "check_inbox", { include_seen: true });
  return structuredContent.entries.find((eintrag) => eintrag.call_id === callId);
}

function bereiteVor(welt, { id, zeilen, modell }) {
  welt.anbieter.gespraechIst(id, gespraechMit(zeilen));
  welt.modell.antworteMit(id, JSON.stringify({ summary: "Kurz.", next_steps: [], objective_achieved: true, ...modell }));
}

export async function ausgehendAusgewertet(t, welt, anruf) {
  bereiteVor(welt, anruf);
  await aufgelegt(welt, anruf.id);
  await ergebnisDa(t, welt, anruf.id);
  assert.equal(welt.modell.aufrufe(anruf.id).length, 1, "Vorbedingung: das Modell hat den Anruf bewertet");
}

export async function eingehendAusgewertet(t, welt, anruf) {
  bereiteVor(welt, anruf);
  await eingehendAufgelegt(welt, anruf.id);
  await ergebnisDa(t, welt, anruf.id);
  await warte(t, welt, { worauf: `${anruf.id} steht im Posteingang`, bis: () => eintragImPosteingang(welt, anruf.id) });
}

const teile = ({ reached, counterparty_answer }) => ({ reached, counterparty_answer });

export async function ergebnisTeile(welt, callId) {
  const ergebnis = await antwortVon(welt, "get_call_result", { call_id: callId, language: "de" });
  const ende = await antwortVon(welt, "await_call_event", { call_id: callId });
  assert.equal(ende.structuredContent.event, "done", "Vorbedingung: der Anruf ist beendet");
  const erwartet = teile(ergebnis.structuredContent);
  assert.deepEqual(teile(ende.structuredContent), erwartet, "await_call_event sagt dasselbe wie get_call_result");
  for (const { content } of [ergebnis, ende]) assert.deepEqual(teile(JSON.parse(content[0].text)), erwartet, "der Text an den Assistenten sagt dasselbe");
  return { ...erwartet, summary: ergebnis.structuredContent.result_summary, zustand: ergebnis.structuredContent.result_state };
}

export async function ergebnisTeileMitPosteingang(welt, callId) {
  const ergebnis = await ergebnisTeile(welt, callId);
  const eintrag = await eintragImPosteingang(welt, callId);
  assert.deepEqual(teile(eintrag), teile(ergebnis), "check_inbox sagt dasselbe wie get_call_result");
  return ergebnis;
}
