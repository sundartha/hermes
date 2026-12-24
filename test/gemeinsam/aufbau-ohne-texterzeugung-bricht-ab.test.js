import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { buildApp } from "../../src/app.js";
import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitAbrechnungsverfolgung } from "../helpers/abrechnungsverfolgung.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { kundeKommtVomTestSelbst } from "../helpers/mandant-aufloesen.js";

const ABHAENGIGKEITEN_OHNE_BELANG = [
  "store audit callFinish lifecycle provisioning ttsStore directiveSynth voiceRender messaging",
  "elevenLabsOutbound inboundBridges consultDelivery durableAuditFor",
].flatMap((zeile) => zeile.split(" "));

const leererDienst = new Proxy(function leererDienst() {}, {
  get: (_ziel, name) => (name === "then" ? undefined : leererDienst),
  apply: () => leererDienst,
});

const abhaengigkeitenOhneTexterzeugung = () => ({
  ...Object.fromEntries(ABHAENGIGKEITEN_OHNE_BELANG.map((name) => [name, leererDienst])),
  config,
  mandantAufloesen: kundeKommtVomTestSelbst,
});

const werkzeugServer = () => ({ registerTool() {}, registerResource() {} });

async function stumm(aufruf) {
  const { log, error, warn } = console;
  Object.assign(console, { log: () => {}, error: () => {}, warn: () => {} });
  try {
    return await aufruf();
  } finally {
    Object.assign(console, { log, error, warn });
  }
}

test("Aufbau der App mit der Texterzeugung aus dem Start gelingt", async () => {
  const { app } = await stumm(() => buildApp(mitAbrechnungsverfolgung(mitTexterzeugung(abhaengigkeitenOhneTexterzeugung()))));
  assert.equal(typeof app, "function");
});

test("Aufbau der App ohne Texterzeugung bricht ab, statt übersetzte Zusammenfassungen still abzuschalten", async () => {
  await assert.rejects(
    stumm(() => buildApp(mitAbrechnungsverfolgung(abhaengigkeitenOhneTexterzeugung()))),
    "buildApp ohne deps.texte muss beim Aufbau abbrechen, sonst liefert /api/calls/:id?language=… die Zusammenfassung unübersetzt",
  );
});

test("Registrierung der MCP-Werkzeuge mit der Texterzeugung aus dem Start gelingt", () => {
  assert.doesNotThrow(() => registerTools(werkzeugServer(), mitTexterzeugung({ identity: null })));
});

test("Registrierung der MCP-Werkzeuge ohne Texterzeugung bricht ab, statt erst beim Aufruf „nicht verfügbar“ zu melden", () => {
  assert.throws(
    () => registerTools(werkzeugServer(), { identity: null }),
    "registerTools ohne texte muss bei der Registrierung abbrechen, sonst melden get_agent_status, get_call_result, list_calls und place_call erst beim Aufruf einen Fehler",
  );
});
