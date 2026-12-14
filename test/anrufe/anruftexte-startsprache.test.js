import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import { startIdp, seedState, mcpPost, toolCall, readToolResult } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { PROBE_ZUGANG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { registerTools } from "../../src/mcp-tools.js";
import { localeFor } from "../../src/i18n/locales.ts";
import { DEFAULT_LANGUAGE, setWorldDefaultLanguageEnabled } from "../../src/konfiguration/standardsprache.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const vorherigeStandardsprache = DEFAULT_LANGUAGE;
before(() => setWorldDefaultLanguageEnabled(true));
after(() => setWorldDefaultLanguageEnabled(vorherigeStandardsprache === "en"));

const ZEITGRENZE_MS = 120_000;
const HINWEIS_ANRUF_LAEUFT = "Call is still running. Please poll get_call_status and try again later.";
const HINWEIS_KEINE_ANRUFE = "No calls yet.";
const WIDGET_SPRACHE_META = "hermes/locale";
const INHALTSSPRACHE_META = "hermes/content_locale";

function captureTools(ctx) {
  const handlers = new Map();
  registerTools({ registerTool: (name, _config, handler) => handlers.set(name, handler), registerResource() {} }, ctx);
  return handlers;
}

async function withGateway(body, fn) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const prev = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = prev;
    await new Promise((resolve) => server.close(resolve));
  }
}

const abgeschlossen = (zusatz) => ({
  id: "call_s1",
  status: "completed",
  direction: "outbound",
  transcript: [],
  ...zusatz,
});

function anrufAnsicht(sprache) {
  const ansicht = localeFor(sprache).anrufAnsicht;
  assert.ok(ansicht, `localeFor("${sprache}").anrufAnsicht traegt Platzhalter, Fehlschlagsatz und Sprecherrollen in der Anrufsprache`);
  return ansicht;
}

async function ergebnisVon(anruf) {
  return withGateway(anruf, async () => {
    const handlers = captureTools({ scopedTenant: "T" });
    return handlers.get("get_call_result")({ call_id: "call_s1", language: anruf.language ?? "de" });
  });
}

test("get_call_result: ein Anruf mit language=fr bekommt die französische Platzhalter-Zusammenfassung und Widget-Sprache fr", async () => {
  const antwort = await ergebnisVon(abgeschlossen({ language: "fr" }));
  assert.equal(antwort.structuredContent.result_summary, anrufAnsicht("fr").awaitSummary);
  assert.match(antwort.structuredContent.result_summary, /^\(Pas encore de résumé disponible/, "der Platzhalter bleibt französisch");
  assert.equal(antwort._meta[WIDGET_SPRACHE_META], "fr");
  assert.equal(INHALTSSPRACHE_META in antwort._meta, false, "hermes/content_locale entfaellt");
});

test("get_call_result: ein Anruf ohne language bekommt die deutsche Platzhalter-Zusammenfassung und Widget-Sprache de", async () => {
  const antwort = await ergebnisVon(abgeschlossen({}));
  assert.equal(antwort.structuredContent.result_summary, anrufAnsicht("de").awaitSummary);
  assert.equal(antwort._meta[WIDGET_SPRACHE_META], "de");
  assert.equal(INHALTSSPRACHE_META in antwort._meta, false, "hermes/content_locale entfaellt");
});

test("get_call_result: fehlgeschlagener Anruf mit language=fr trägt den französischen Fehlertext, ohne language den deutschen", async () => {
  const fr = await ergebnisVon(abgeschlossen({ status: "failed", failureReason: "no_answer", language: "fr" }));
  const de = await ergebnisVon(abgeschlossen({ status: "failed", failureReason: "no_answer" }));
  assert.equal(fr.structuredContent.result_summary, anrufAnsicht("fr").callFailedSummary("no_answer"));
  assert.equal(de.structuredContent.result_summary, anrufAnsicht("de").callFailedSummary("no_answer"));
  assert.notEqual(fr.structuredContent.result_summary, de.structuredContent.result_summary);
});

test("get_call_result: laufender Anruf meldet 'noch aktiv' in jeder Startsprache englisch", async () => {
  const fr = await ergebnisVon(abgeschlossen({ status: "active", language: "fr" }));
  const de = await ergebnisVon(abgeschlossen({ status: "active" }));
  assert.equal(fr.content[0].text, HINWEIS_ANRUF_LAEUFT, "der Hinweis an die KI ist auch bei language=fr englisch");
  assert.equal(de.content[0].text, HINWEIS_ANRUF_LAEUFT, "der Hinweis an die KI ist auch ohne language englisch");
});


test("get_call_status: Sprecherrollen der letzten Zeilen folgen der Startsprache des Anrufs", async () => {
  const lesen = (language) =>
    withGateway(
      abgeschlossen({ status: "active", language, transcript: [{ role: "counterparty", text: "Hallo" }] }),
      () => captureTools({ scopedTenant: "T" }).get("get_call_status")({ call_id: "call_s1", language: language ?? "de" }),
    );
  const fr = await lesen("fr");
  const de = await lesen(undefined);
  assert.deepEqual(fr.structuredContent.last_transcript_lines, [`${anrufAnsicht("fr").roleCounterparty}: Hallo`]);
  assert.deepEqual(fr.structuredContent.last_transcript_lines, ["Interlocuteur: Hallo"], "die Gegenseite heisst bei language=fr Interlocuteur");
  assert.deepEqual(de.structuredContent.last_transcript_lines, [`${anrufAnsicht("de").roleCounterparty}: Hallo`]);
});

test("/mcp list_calls: Leerliste ohne Anruf ist englisch, Widget-Sprache deutsch, auch bei Weltstandard en", { timeout: ZEITGRENZE_MS }, async () => {
  const srv = await starteHermesAufPglite({ env: { MCP_AUTH: "token", MCP_AUTH_TOKEN: "t-startsprache-probe", MCP_UI_ENABLED: "true" } });
  try {
    const antwort = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, "t-startsprache-probe", toolCall("list_calls")));
    assert.equal(antwort.content[0].text, HINWEIS_KEINE_ANRUFE, "die Leerliste an die KI ist englisch");
    assert.equal(antwort._meta[WIDGET_SPRACHE_META], "de");
  } finally {
    await srv.stop();
  }
});

test("Probe-MCP list_calls: Leerliste ohne Anruf ist englisch, auch bei Weltstandard en", { timeout: ZEITGRENZE_MS }, async () => {
  const idp = await startIdp();
  const srv = await starteHermesAufPglite({
    env: { MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, HERMES_PROBE_TOKEN: PROBE_ZUGANG_SCHLUESSEL },
    seed: seedState({}),
  });
  try {
    const antwort = await readToolResult(
      await mcpPost(`${srv.localUrl}/intern/probe/mcp`, PROBE_ZUGANG_SCHLUESSEL, toolCall("list_calls", { language: "de" })),
    );
    assert.equal(antwort.content[0].text, HINWEIS_KEINE_ANRUFE, "die Leerliste an die KI ist englisch");
  } finally {
    await srv.stop();
    await idp.close();
  }
});

const FREMDES_ZIEL = "+15551234567";
const ERLAUBTES_ZIEL = "+4915112345678";
const HTTP_ABBRUCH_VOR_WAHL = 409;

async function postAnruf(srv, zusatz) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: FREMDES_ZIEL, objective: "Termin", opening_sentence: "Es geht um Folgendes: Termin.", ...zusatz }),
  });
  return { status: antwort.status, body: await antwort.json() };
}

test("Land-Gate ueber /api/calls: die Ablehnung ist in jeder Startsprache englisch, auch ohne Startsprache", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({ env: { ALLOWED_COUNTRY_CODES: "+49", METRICS_ENABLED: "true" } });
  try {
    const fr = await postAnruf(srv, { language: "fr" });
    const ohne = await postAnruf(srv, {});
    assert.equal(fr.status, 403);
    assert.equal(ohne.status, 403);
    assert.equal(fr.body.error, `Country code of ${FREMDES_ZIEL} is not allowed. Call refused.`, "franzoesischer Auftrag: der Sperrtext ist englisch");
    assert.equal(ohne.body.error, `Country code of ${FREMDES_ZIEL} is not allowed. Call refused.`, "ohne Startsprache: der Sperrtext ist englisch");
    assert.equal(fr.body.reason, "land");
    assert.equal(ohne.body.reason, "land");
    await srv.warteBis(t, () => /call_denied \{[^}]*"grund":"land"[^}]*"language":"fr"/.test(srv.stdout));
    await srv.warteBis(t, () => /call_denied \{[^}]*"grund":"land"[^}]*"language":"de"/.test(srv.stdout));
    const frei = await postAnruf(srv, { to: ERLAUBTES_ZIEL, language: "fr" });
    assert.equal(frei.status, HTTP_ABBRUCH_VOR_WAHL, "ohne Sperrgrund passiert derselbe Aufbau alle Gates");
    assert.equal(frei.body.grund, "tts_fehler");
  } finally {
    await srv.stop();
  }
});
