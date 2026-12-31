import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { anrufLesenDauertZuLange, anrufLesenWiederSchnell } from "../gemeinsam/lesefrist-ablaufen-lassen.js";
import { mcpPost, readToolResult, seedCall, seedState, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ENDE = "2026-12-28T10:00:00.000Z";
const ZUSAMMENFASSUNG = "Der Termin am Donnerstag um zehn Uhr ist vereinbart.";
const NICHT_ERREICHBAR = "The phone agent is currently unavailable. Please try again later.";
const NICHTS_NEUES = {
  event: "none",
  event_id: null,
  questions: [],
  status: null,
  failure_reason: null,
  result_summary: null,
  result_pending: null,
  reached: null,
  counterparty_answer: null,
  next_steps: [],
  no_next_steps: false,
};

const GRENZE = Object.freeze({ timeout: 120_000 });
const ANRUF = Object.freeze({
  langsam: "call_9482_langsam",
  ergebnisLangsam: "call_9482_ergebnis_langsam",
  gesperrt: "call_9482_gesperrt",
  ergebnisGesperrt: "call_9482_ergebnis_gesperrt",
  get_call_status: "call_9482_status",
  get_call_result: "call_9482_ergebnis",
});

let hermes;
let zwischenstation;
let vorDemErgebnis = async () => {};

before(async () => {
  zwischenstation = await starteAttrappe(async (anfrage, antwort) => {
    if (/^\/api\/calls\/[^/?]+\?/.test(anfrage.url)) await vorDemErgebnis();
    const eigene = Object.entries(anfrage.headers).filter(([name]) => name.startsWith("x-internal-"));
    const weitergereicht = await abrufMitFrist(`${hermes.localUrl}${anfrage.url}`, { headers: Object.fromEntries(eigene) });
    antwort.writeHead(weitergereicht.status, { "content-type": "application/json" });
    antwort.end(await weitergereicht.text());
  });
  hermes = await starteHermesAufTestdatenbank({
    env: { CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true", GATEWAY_URL: zwischenstation.url },
    seed: seedState({
      calls: Object.values(ANRUF).map((id) => seedCall({ id, status: "completed", endedAt: ENDE, summary: ZUSAMMENFASSUNG, auswertung: "fertig" })),
    }),
  });
}, GRENZE);

after(async () => {
  await hermes?.stop();
  await zwischenstation?.close();
});

const werkzeug = async (name, anruf) =>
  readToolResult(await mcpPost(`${hermes.localUrl}/mcp`, null, toolCall(name, { call_id: anruf, language: "de" })));

async function mitStoerung({ stoere, behebe, erstBeimErgebnis = false }, lauf) {
  if (erstBeimErgebnis) vorDemErgebnis = () => stoere(hermes.sql);
  else await stoere(hermes.sql);
  try {
    return await lauf();
  } finally {
    vorDemErgebnis = async () => {};
    await behebe(hermes.sql);
  }
}

const ZU_LANGSAM = Object.freeze({ stoere: anrufLesenDauertZuLange, behebe: anrufLesenWiederSchnell });
const GESPERRT = Object.freeze({
  stoere: (sql) => sql("REVOKE SELECT ON call FROM hermes_dienst"),
  behebe: (sql) => sql("GRANT SELECT ON call TO hermes_dienst"),
});

async function meldetDasEnde(anruf) {
  const { structuredContent } = await werkzeug("await_call_event", anruf);
  assert.equal(structuredContent.event, "done");
  assert.equal(structuredContent.result_summary, ZUSAMMENFASSUNG);
}

const textVon = (antwort) => antwort.content.map(({ text }) => text).join("\n");

function meldetNichtErreichbar(antwort) {
  assert.equal(antwort.isError, true, JSON.stringify(antwort));
  assert.equal(textVon(antwort), NICHT_ERREICHBAR);
}

test("Dauert das Lesen eines beendeten Anrufs zu lange, meldet await_call_event nichts Neues und beim nächsten Mal das Ende mit Zusammenfassung", GRENZE, async () => {
  const antwort = await mitStoerung(ZU_LANGSAM, () => werkzeug("await_call_event", ANRUF.langsam));
  assert.deepEqual(antwort.structuredContent, NICHTS_NEUES, textVon(antwort));
  await meldetDasEnde(ANRUF.langsam);
});

test("Dauert erst das Lesen des Ergebnisses zu lange, meldet await_call_event nichts Neues statt eines Endes ohne Ergebnis und beim nächsten Mal das Ende mit Zusammenfassung", GRENZE, async () => {
  const antwort = await mitStoerung({ ...ZU_LANGSAM, erstBeimErgebnis: true }, () => werkzeug("await_call_event", ANRUF.ergebnisLangsam));
  assert.deepEqual(antwort.structuredContent, NICHTS_NEUES, textVon(antwort));
  await meldetDasEnde(ANRUF.ergebnisLangsam);
});

test("Darf Hermes die Anrufe nicht lesen, meldet await_call_event den Telefon-Agenten als nicht erreichbar, statt endlos nichts Neues", GRENZE, async () => {
  meldetNichtErreichbar(await mitStoerung(GESPERRT, () => werkzeug("await_call_event", ANRUF.gesperrt)));
});

test("Darf Hermes das Ergebnis nach dem Ende nicht lesen, meldet await_call_event den Telefon-Agenten als nicht erreichbar, statt endlos nichts Neues", GRENZE, async () => {
  meldetNichtErreichbar(await mitStoerung({ ...GESPERRT, erstBeimErgebnis: true }, () => werkzeug("await_call_event", ANRUF.ergebnisGesperrt)));
});

for (const name of ["get_call_status", "get_call_result"]) {
  test(`Dauert das Lesen des Anrufs zu lange, meldet ${name} den Telefon-Agenten als nicht erreichbar`, GRENZE, async () => {
    meldetNichtErreichbar(await mitStoerung(ZU_LANGSAM, () => werkzeug(name, ANRUF[name])));
  });
}
