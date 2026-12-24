import test from "node:test";
import assert from "node:assert/strict";
import {
  registerTools,
  PLACE_CALL_HOP_TIMEOUT_MS,
} from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { MCP_TEXTS } from "../../src/i18n/mcp-texts.ts";
import { SUPPORTED_LANGUAGES } from "../../src/i18n/locales.ts";
import { config } from "../../src/config.ts";
import { DEDUP_WINDOW_MS, findDuplicateOutboundCall } from "../../src/anrufe/call-dedup.ts";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const BRIEFING_STEPS = 2;
const ONE_SECOND_MS = 1000;
const FIVE_SECONDS_MS = 5000;

function captureTools(ctx) {
  const handlers = new Map();
  const fakeServer = {
    registerTool(name, _config, handler) {
      handlers.set(name, handler);
    },
    registerResource() {},
  };
  registerTools(fakeServer, mitTexterzeugung(ctx));
  return handlers;
}

test("1: PLACE_CALL_HOP_TIMEOUT_MS liegt STRUKTURELL ueber dem Vorwahl-Budget des Servers", () => {
  assert.ok(config.llm.briefingTimeoutMs > 0, "config.llm.briefingTimeoutMs muss positiv sein");

  const vorwahlBudget = BRIEFING_STEPS * config.llm.briefingTimeoutMs;
  assert.ok(
    PLACE_CALL_HOP_TIMEOUT_MS > vorwahlBudget,
    `PLACE_CALL_HOP_TIMEOUT_MS (${PLACE_CALL_HOP_TIMEOUT_MS}) muss > Vorwahl-Budget (${vorwahlBudget}) sein`,
  );
});

test("2: DEDUP_WINDOW_MS ist mindestens so gross wie PLACE_CALL_HOP_TIMEOUT_MS", () => {
  assert.ok(
    DEDUP_WINDOW_MS >= PLACE_CALL_HOP_TIMEOUT_MS,
    "ein Host-Retry NACH unserem Fristablauf muss noch im Dedup-Fenster landen",
  );
});

test("3: ein Zeitablauf auf place_call wird zu call_start_unconfirmed, in jeder Sprache englisch", async () => {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    const err = new Error("timed out");
    err.name = "TimeoutError";
    throw err;
  };
  try {
    for (const language of SUPPORTED_LANGUAGES) {
      const handlers = captureTools({ identity: null, scopedTenant: "tenant_hopfrist", language });
      const result = await handlers.get("place_call")({ to: "+491511234", objective: "Test", opening_sentence: satzAusAuftrag("Test", language), language });
      assert.equal(result.isError, true, `language=${language} muss isError sein`);
      assert.equal(result.content[0].text, MCP_TEXTS.en.errors.call_start_unconfirmed, `language=${language}: Fehlertext ist englisch`);
    }
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("4: ein TypeError bleibt bei seiner eigenen Meldung (Gegenprobe zu isAbortError)", async () => {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError("network down");
  };
  try {
    const handlers = captureTools({ identity: null, scopedTenant: "tenant_hopfrist2", language: "de" });
    const result = await handlers.get("place_call")({ to: "+491511234", objective: "Test", opening_sentence: "Es geht um Folgendes: Test.", language: "de" });
    assert.equal(result.isError, true);
    assert.notEqual(result.content[0].text, MCP_TEXTS.en.errors.call_start_unconfirmed);
    assert.equal(result.content[0].text, MCP_TEXTS.en.errors.upstream_unreachable, "der Netzfehler ist auch bei deutschem Auftrag englisch");
  } finally {
    globalThis.fetch = prevFetch;
  }
});

const NOW = Date.parse("2026-09-18T12:00:00.000Z");
const IM_FENSTER = new Date(NOW - ONE_SECOND_MS).toISOString();
const AUSSER_FENSTER = new Date(NOW - DEDUP_WINDOW_MS - ONE_SECOND_MS).toISOString();

test("5: findDuplicateOutboundCall - Treffer, Richtung, Ziel, Fenster, Eingabe-Robustheit", () => {
  const treffer = { direction: "outbound", to: "+491511111111", startedAt: IM_FENSTER };
  assert.equal(
    findDuplicateOutboundCall([treffer], { to: "+491511111111", nowMs: NOW }),
    treffer,
    "Treffer im Fenster",
  );

  const inbound = { direction: "inbound", to: "+491511111111", startedAt: IM_FENSTER };
  assert.equal(
    findDuplicateOutboundCall([inbound], { to: "+491511111111", nowMs: NOW }),
    null,
    "falsche Richtung darf nicht treffen",
  );

  const anderesZiel = { direction: "outbound", to: "+491522222222", startedAt: IM_FENSTER };
  assert.equal(
    findDuplicateOutboundCall([anderesZiel], { to: "+491511111111", nowMs: NOW }),
    null,
    "anderes Ziel darf nicht treffen",
  );

  const ausserFenster = { direction: "outbound", to: "+491511111111", startedAt: AUSSER_FENSTER };
  assert.equal(
    findDuplicateOutboundCall([ausserFenster], { to: "+491511111111", nowMs: NOW }),
    null,
    "ausserhalb des Fensters darf nicht treffen",
  );

  const kaputtesStartedAt = { direction: "outbound", to: "+491511111111", startedAt: "quatsch" };
  assert.equal(
    findDuplicateOutboundCall([kaputtesStartedAt], { to: "+491511111111", nowMs: NOW }),
    null,
    "fehlendes/unparsebares startedAt zaehlt nicht ins Fenster",
  );

  assert.equal(findDuplicateOutboundCall([], { to: "+491511111111", nowMs: NOW }), null, "leere Liste");

  const aelter = { direction: "outbound", to: "+491511111111", startedAt: new Date(NOW - FIVE_SECONDS_MS).toISOString() };
  const neuer = { direction: "outbound", to: "+491511111111", startedAt: new Date(NOW - ONE_SECOND_MS).toISOString() };
  assert.equal(
    findDuplicateOutboundCall([aelter, neuer], { to: "+491511111111", nowMs: NOW }),
    neuer,
    "bei zwei Treffern gewinnt der juengste",
  );

  assert.equal(
    findDuplicateOutboundCall([treffer], { to: "", nowMs: NOW }),
    null,
    "leeres to darf nicht treffen",
  );
  assert.equal(
    findDuplicateOutboundCall(null, { to: "+491511111111", nowMs: NOW }),
    null,
    "Nicht-Array darf nicht werfen",
  );
});
