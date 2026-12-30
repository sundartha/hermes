import assert from "node:assert/strict";
import { test } from "node:test";

import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { anrufLesenDauertZuLange, anrufLesenWiederSchnell } from "../gemeinsam/lesefrist-ablaufen-lassen.js";
import { mcpPost, readToolResult, seedCall, seedState, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ANRUF = "call_9482_beendet";
const ENDE = "2026-12-28T10:00:00.000Z";
const ZUSAMMENFASSUNG = "Der Termin am Donnerstag um zehn Uhr ist vereinbart.";
const NICHT_ERREICHBAR = "The phone agent is currently unavailable. Please try again later.";
const ANRUFE_NICHT_LESBAR_SQL = "REVOKE SELECT ON call FROM hermes_dienst";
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

async function mitBeendetemAnruf(t, lauf) {
  let stoerung = async () => {};
  const stoereVorDemErgebnis = (neue) => {
    stoerung = neue;
  };
  let hermes;
  const zwischenstation = await starteAttrappe(async (anfrage, antwort) => {
    if (anfrage.url.startsWith(`/api/calls/${ANRUF}?`)) await stoerung();
    const eigene = Object.entries(anfrage.headers).filter(([name]) => name.startsWith("x-internal-"));
    const weitergereicht = await abrufMitFrist(`${hermes.localUrl}${anfrage.url}`, { headers: Object.fromEntries(eigene) });
    antwort.writeHead(weitergereicht.status, { "content-type": "application/json" });
    antwort.end(await weitergereicht.text());
  });
  t.after(() => zwischenstation.close());
  hermes = await starteHermesAufTestdatenbank({
    env: { CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true", GATEWAY_URL: zwischenstation.url },
    seed: seedState({
      calls: [seedCall({ id: ANRUF, status: "completed", endedAt: ENDE, summary: ZUSAMMENFASSUNG, auswertung: "fertig" })],
    }),
  });
  t.after(() => hermes.stop());
  const werkzeug = async (name) =>
    readToolResult(await mcpPost(`${hermes.localUrl}/mcp`, null, toolCall(name, { call_id: ANRUF, language: "de" })));
  await lauf({ sql: hermes.sql, werkzeug, stoereVorDemErgebnis });
}

async function meldetDasEnde(werkzeug) {
  const { structuredContent } = await werkzeug("await_call_event");
  assert.equal(structuredContent.event, "done");
  assert.equal(structuredContent.result_summary, ZUSAMMENFASSUNG);
}

const textVon = (antwort) => antwort.content.map(({ text }) => text).join("\n");

function meldetNichtErreichbar(antwort) {
  assert.equal(antwort.isError, true, JSON.stringify(antwort));
  assert.equal(textVon(antwort), NICHT_ERREICHBAR);
}

test("Dauert das Lesen eines beendeten Anrufs zu lange, meldet await_call_event nichts Neues und beim nächsten Mal das Ende mit Zusammenfassung", async (t) => {
  await mitBeendetemAnruf(t, async ({ sql, werkzeug }) => {
    await anrufLesenDauertZuLange(sql);
    const antwort = await werkzeug("await_call_event");
    assert.deepEqual(antwort.structuredContent, NICHTS_NEUES, textVon(antwort));
    await anrufLesenWiederSchnell(sql);
    await meldetDasEnde(werkzeug);
  });
});

test("Dauert erst das Lesen des Ergebnisses zu lange, meldet await_call_event nichts Neues statt eines Endes ohne Ergebnis und beim nächsten Mal das Ende mit Zusammenfassung", async (t) => {
  await mitBeendetemAnruf(t, async ({ sql, werkzeug, stoereVorDemErgebnis }) => {
    stoereVorDemErgebnis(() => anrufLesenDauertZuLange(sql));
    const antwort = await werkzeug("await_call_event");
    assert.deepEqual(antwort.structuredContent, NICHTS_NEUES, textVon(antwort));
    stoereVorDemErgebnis(async () => {});
    await anrufLesenWiederSchnell(sql);
    await meldetDasEnde(werkzeug);
  });
});

test("Darf Hermes die Anrufe nicht lesen, meldet await_call_event den Telefon-Agenten als nicht erreichbar, statt endlos nichts Neues", async (t) => {
  await mitBeendetemAnruf(t, async ({ sql, werkzeug }) => {
    await sql(ANRUFE_NICHT_LESBAR_SQL);
    meldetNichtErreichbar(await werkzeug("await_call_event"));
  });
});

test("Darf Hermes das Ergebnis nach dem Ende nicht lesen, meldet await_call_event den Telefon-Agenten als nicht erreichbar, statt endlos nichts Neues", async (t) => {
  await mitBeendetemAnruf(t, async ({ sql, werkzeug, stoereVorDemErgebnis }) => {
    stoereVorDemErgebnis(() => sql(ANRUFE_NICHT_LESBAR_SQL));
    meldetNichtErreichbar(await werkzeug("await_call_event"));
  });
});

for (const name of ["get_call_status", "get_call_result"]) {
  test(`Dauert das Lesen des Anrufs zu lange, meldet ${name} den Telefon-Agenten als nicht erreichbar`, async (t) => {
    await mitBeendetemAnruf(t, async ({ sql, werkzeug }) => {
      await anrufLesenDauertZuLange(sql);
      meldetNichtErreichbar(await werkzeug(name));
    });
  });
}
