import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { mcpPost, readRpcMessage, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { legacySnapshotTestdatenbank } from "../mcp-draht-pfade.js";
import { widgetUriTeile } from "../mcp-vertrag-pruefung.js";
import { kindUmgebung } from "./kind-umgebung.mjs";
import { skriptLauf } from "./skript-lauf.js";

const WIDGET_AGENT_STATUS = "agent-status";
const WIDGET_MY_NUMBER = "my-number";
const WIDGET_CALLS = "calls";
const WIDGET_CALL = "call";
const ALL_WIDGET_IDS = [WIDGET_AGENT_STATUS, WIDGET_MY_NUMBER, WIDGET_CALLS, WIDGET_CALL];
const WIDGET_DES_WERKZEUGS = {
  place_call: WIDGET_CALL,
  get_agent_number: WIDGET_MY_NUMBER,
  list_calls: WIDGET_CALLS,
  get_agent_status: WIDGET_AGENT_STATUS,
};
const KIND = fileURLToPath(new URL("./widget-kennung-kind.mjs", import.meta.url));
const ZEITGRENZE_MS = 120_000;
const NICHT_GEFUNDEN = -32602;

function sha256Of(html) {
  return crypto.createHash("sha256").update(html, "utf8").digest("hex");
}

const adresseMitKennung = (widgetId, html) => `ui://hermes/${widgetId}/${sha256Of(html)}.html`;
const resourceUriVon = (definition) => definition?._meta?.ui?.resourceUri;

test("Widget-Kennung: resources/list und tools/list nennen die Adresse mit Kennung der gelesenen Bytes", async () => {
  const draht = await legacySnapshotTestdatenbank({ MCP_UI_ENABLED: "true" }, { ressourcen: true });
  const gelistet = draht.resources.map((eintrag) => eintrag.uri).sort();
  const erwartet = Object.entries(draht.inhalte).map(([uri, html]) => adresseMitKennung(widgetUriTeile(uri)?.widgetId, html));
  assert.deepEqual(gelistet, erwartet.sort(), "resources/list nennt je Widget die Adresse mit dem SHA-256 der gelesenen Bytes");
  assert.equal(gelistet.length, ALL_WIDGET_IDS.length);
  for (const [werkzeug, widgetId] of Object.entries(WIDGET_DES_WERKZEUGS)) {
    const genannt = resourceUriVon(draht.tools.find((tool) => tool.name === werkzeug));
    assert.ok(gelistet.includes(genannt), `${werkzeug}: tools/list nennt eine gelistete Adresse mit Kennung`);
    assert.ok(genannt.startsWith(`ui://hermes/${widgetId}/`), `${werkzeug} traegt ${widgetId}`);
  }
});

async function adressenImKind(zusatz = {}) {
  const lauf = await skriptLauf("widget-kennung-kind.mjs", [process.execPath, KIND], {
    env: kindUmgebung({ NODE_ENV: "test", ...zusatz }),
  });
  assert.equal(lauf.status, 0, lauf.stderr);
  return JSON.parse(lauf.stdout.split("\n").at(-1));
}

test("Widget-Kennung: ein geaendertes Zeichen im Aussehen der Anrufliste aendert nur die Adresse von calls", { timeout: ZEITGRENZE_MS }, async () => {
  const { ressourcen: vorher } = await adressenImKind();
  const { ressourcen: nachher } = await adressenImKind({ AUSSEHEN_CALLS_AENDERN: "1" });
  assert.notEqual(nachher[WIDGET_CALLS], vorher[WIDGET_CALLS], "calls bekommt mit anderen Bytes eine andere Adresse");
  for (const widgetId of [WIDGET_AGENT_STATUS, WIDGET_MY_NUMBER, WIDGET_CALL]) {
    assert.equal(nachher[widgetId], vorher[widgetId], `${widgetId} behaelt seine Adresse`);
  }
});

async function widgetServer(t) {
  const srv = await starteHermesAufTestdatenbank({ seed: seedState({}), env: { MCP_UI_ENABLED: "true" } });
  t.after(() => srv.stop());
  const sende = (method, params) => mcpPost(`${srv.localUrl}/mcp`, null, { jsonrpc: "2.0", id: 1, method, params });
  return {
    lies: async (uri) => readRpcMessage(await sende("resources/read", { uri })),
  };
}

test("Widget-Adresse: ein unbekannter Widget-Name bleibt not found", async (t) => {
  const server = await widgetServer(t);
  for (const widgetId of ["unbekannt", "constructor"]) {
    const antwort = await server.lies(`ui://hermes/${widgetId}/v68.html`);
    assert.equal(antwort.error?.code, NICHT_GEFUNDEN, `${widgetId}: Fehlercode`);
    assert.match(antwort.error.message, /not found/, `${widgetId}: Meldung`);
    assert.equal(antwort.result, undefined, `${widgetId}: kein Inhalt`);
  }
});
