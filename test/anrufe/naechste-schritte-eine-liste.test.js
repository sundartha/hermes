import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ergebnisAusBestand } from "../../src/begriffe/call-result.ts";
import { mcpPost, readToolResult, toolCall } from "../helpers.js";
import { FERTIG } from "./gespraech-nach-auflegen.js";
import { ERSTER_ABRUF_NACH_MS, aufgelegt, eingehendAufgelegt, ergebnisDa, starteWelt, warte } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const RUECKRUFBITTE = "Bitte rufen Sie morgen zurück.";
const KARTENNUMMER = "4111 1111 1111 1111";
const RUECKRUF = { who: "assistant", what: "Morgen zurückrufen.", until: "2026-12-27" };
let welt;

before(async () => {
  welt = await starteWelt({ env: { CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true" } });
}, START);

after(() => welt?.stop());

const mitRueckrufbitte = (callId) => {
  const { status, rumpf } = FERTIG(callId);
  return { status, rumpf: { ...rumpf, transcript: [...rumpf.transcript, { role: "user", message: RUECKRUFBITTE }] } };
};

function modellAntwortet(callId, felder) {
  welt.anbieter.gespraechIst(callId, mitRueckrufbitte);
  welt.modell.antworteMit(callId, JSON.stringify({ summary: "Die Praxis bittet um Rückruf.", actionItems: [], objective_achieved: false, ...felder }));
}

async function ausgewertet(t, callId, felder) {
  modellAntwortet(callId, felder);
  await aufgelegt(welt, callId);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, callId);
  return callId;
}

async function eingehendAusgewertet(t, callId, felder) {
  modellAntwortet(callId, felder);
  await eingehendAufgelegt(welt, callId);
  await welt.vergehen(ERSTER_ABRUF_NACH_MS);
  await ergebnisDa(t, welt, callId);
  await warte(t, welt, { worauf: `${callId} steht im Posteingang`, bis: () => eintragImPosteingang(callId) });
  return callId;
}

async function antwortVon(name, argumente) {
  const antwort = await readToolResult(await mcpPost(`${welt.srv.localUrl}/mcp`, null, toolCall(name, argumente)));
  assert.notEqual(antwort.isError, true, `${name}: ${JSON.stringify(antwort)}`);
  return antwort;
}

const holeErgebnis = (callId) => antwortVon("get_call_result", { call_id: callId, language: "de" });

async function warteAufEnde(callId) {
  const antwort = await antwortVon("await_call_event", { call_id: callId, language: "de" });
  assert.equal(antwort.structuredContent.event, "done", "Vorbedingung: der Anruf ist beendet");
  return antwort;
}

async function eintragImPosteingang(callId) {
  const { structuredContent } = await antwortVon("check_inbox", { include_seen: true, language: "de" });
  return structuredContent.entries.find((eintrag) => eintrag.call_id === callId);
}

async function schritteNachDemAnruf(callId) {
  const [ergebnis, ende] = [await holeErgebnis(callId), await warteAufEnde(callId)];
  for (const { structuredContent, content } of [ergebnis, ende]) {
    assert.deepEqual(JSON.parse(content[0].text).next_steps, structuredContent.next_steps, "der Text an den Assistenten nennt dieselben Schritte");
  }
  assert.deepEqual(ende.structuredContent.next_steps, ergebnis.structuredContent.next_steps, "beide Werkzeuge nennen dieselben Schritte");
  return ergebnis.structuredContent.next_steps;
}

test("bittet die Gegenseite um einen Rückruf morgen, steht er mit „wer“, „was“ und „bis wann“ in den nächsten Schritten", GRENZE, async (t) => {
  const id = await ausgewertet(t, "call_schritte_rueckruf", { next_steps: [RUECKRUF] });
  const [anfrage] = welt.modell.aufrufe(id);
  assert.ok(anfrage.includes(RUECKRUFBITTE), "Vorbedingung: die Bitte liegt dem Modell vor");
  assert.deepEqual(await schritteNachDemAnruf(id), [RUECKRUF]);
});

test("eine Kartennummer in einem Schritt ist in allen drei Werkzeugen maskiert, und keines nennt noch den einzelnen Schritt next_step", GRENZE, async (t) => {
  const id = await eingehendAusgewertet(t, "call_schritte_karte", {
    next_step: "Karte prüfen",
    next_steps: [{ who: "customer", what: `Karte ${KARTENNUMMER} prüfen.`, until: null }],
  });
  const maskiert = [{ who: "customer", what: "Karte ****1111 prüfen.", until: null }];
  assert.deepEqual(await schritteNachDemAnruf(id), maskiert);
  assert.deepEqual((await eintragImPosteingang(id)).next_steps, maskiert);
  for (const antwort of [await holeErgebnis(id), await warteAufEnde(id), await antwortVon("check_inbox", { include_seen: true, language: "de" })]) {
    const alles = JSON.stringify(antwort);
    assert.ok(!alles.includes(KARTENNUMMER), "die Kartennummer steht nirgends in der Antwort");
    assert.ok(!/next_step\b/.test(alles), "der einzelne Schritt ist in der Liste aufgegangen");
  }
});

test("liegt ein Emoji genau auf der Längengrenze eines nächsten Schritts, bekommt der Kunde trotzdem Zusammenfassung und Schritt", GRENZE, async (t) => {
  const id = await ausgewertet(t, "call_schritte_emoji_grenze", { next_steps: [{ who: "customer", what: `${"x".repeat(199)}😀`, until: null }] });
  const { result_pending, result_summary, next_steps } = (await holeErgebnis(id)).structuredContent;
  assert.deepEqual({ result_pending, result_summary, next_steps }, {
    result_pending: false,
    result_summary: "Die Praxis bittet um Rückruf.",
    next_steps: [{ who: "customer", what: `${"x".repeat(199)}\uFFFD`, until: null }],
  });
});

for (const { fall, gespeichert, schritte } of [
  {
    fall: "eine Liste in der alten Form",
    gespeichert: { nextStep: null, nextSteps: [{ type: "callback", text: "Zurückrufen", at: "2026-12-27T10:00" }] },
    schritte: [{ who: null, what: "Zurückrufen", until: "2026-12-27T10:00" }],
  },
  {
    fall: "nur ein einzelner nächster Schritt",
    gespeichert: { nextStep: "Kalender eintragen", nextSteps: [] },
    schritte: [{ who: "customer", what: "Kalender eintragen", until: null }],
  },
  {
    fall: "Liste und einzelner Schritt nebeneinander, dann gilt die Liste",
    gespeichert: { nextStep: "Kalender eintragen", nextSteps: [{ type: "appointment", text: "Termin am Dienstag", at: null }] },
    schritte: [{ who: null, what: "Termin am Dienstag", until: null }],
  },
])
  test(`Ein vor der Umstellung gespeichertes Ergebnis nennt seine nächsten Schritte in der neuen Form: ${fall}`, () => {
    assert.deepEqual(ergebnisAusBestand({ result: { outcome: "Rückruf vereinbart.", ...gespeichert } }).nextSteps, schritte);
  });
