import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { mcpPost, readRpcMessage, readToolResult, seedState } from "../helpers.js";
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
const FREMDE_KENNUNG = "a".repeat(64);

function sha256Of(html) {
  return crypto.createHash("sha256").update(html, "utf8").digest("hex");
}

const adresseMitKennung = (widgetId, html) => `ui://hermes/${widgetId}/${sha256Of(html)}.html`;
const resourceUriVon = (definition) => definition?._meta?.ui?.resourceUri;

async function gelesenerText(lesen) {
  const { contents } = await lesen();
  return contents[0].text;
}

async function angemeldeteWidgets() {
  const ressourcen = {};
  const werkzeuge = {};
  const server = {
    registerTool(name, definition) {
      werkzeuge[name] = definition;
    },
    registerResource(...argumente) {
      const [name, uri, , lesen] = argumente;
      if (typeof uri !== "string") return;
      ressourcen[name] = { uri, lesen };
    },
  };
  registerTools(server, mitTexterzeugung({ uiHost: { enabled: true }, language: "en" }));
  for (const eintrag of Object.values(ressourcen)) eintrag.html = await gelesenerText(eintrag.lesen);
  return { ressourcen, werkzeuge };
}

test("Widget-Kennung: jede angemeldete Widget-Ressource heisst ui://hermes/<widget>/<SHA-256 der ausgelieferten Bytes>.html", async () => {
  const { ressourcen } = await angemeldeteWidgets();
  assert.deepEqual(Object.keys(ressourcen).sort(), [...ALL_WIDGET_IDS].sort());
  for (const widgetId of ALL_WIDGET_IDS) {
    const { uri, html } = ressourcen[widgetId];
    assert.equal(uri, adresseMitKennung(widgetId, html), `${widgetId}: die Adresse traegt den SHA-256 der Bytes, die resources/read liefert`);
  }
});

test("Widget-Kennung: _meta.ui.resourceUri der vier Werkzeuge nennt die Adresse mit Kennung ihres Widgets", async () => {
  const { ressourcen, werkzeuge } = await angemeldeteWidgets();
  for (const [werkzeug, widgetId] of Object.entries(WIDGET_DES_WERKZEUGS)) {
    const genannt = resourceUriVon(werkzeuge[werkzeug]);
    assert.equal(genannt, adresseMitKennung(widgetId, ressourcen[widgetId].html), `${werkzeug} nennt die Adresse mit Kennung von ${widgetId}`);
  }
});

test("Widget-Kennung: am Draht von http-legacy-ui nennen resources/list und tools/list die Adresse mit Kennung der gelesenen Bytes", async () => {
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
    werkzeuge: async () => (await readToolResult(await sende("tools/list"))).tools,
    lies: async (uri) => readRpcMessage(await sende("resources/read", { uri })),
  };
}

const genannteAdresse = (werkzeuge, name) => resourceUriVon(werkzeuge.find((tool) => tool.name === name));

test("Widget-Adresse: die vor einem Deploy in tools/list genannte Adresse liefert danach das aktuelle Widget", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { werkzeuge: vorherige } = await adressenImKind({ AUSSEHEN_CALLS_AENDERN: "1" });
  const vorDemDeploy = vorherige.list_calls;
  const server = await widgetServer(t);
  const aktuell = genannteAdresse(await server.werkzeuge(), "list_calls");
  assert.notEqual(vorDemDeploy, aktuell, "der Deploy hat die Adresse der Anrufliste geaendert");
  const antwort = await server.lies(vorDemDeploy);
  assert.equal(antwort.error, undefined, "die Adresse von vor dem Deploy bleibt lesbar");
  const [inhalt] = antwort.result.contents;
  assert.equal(adresseMitKennung(WIDGET_CALLS, inhalt.text), aktuell, "sie liefert das aktuelle HTML der Anrufliste");
});

test("Widget-Adresse: alte Versionsnummer und fremde Kennung liefern je Widget dasselbe wie die aktuelle Adresse", async (t) => {
  const server = await widgetServer(t);
  const werkzeuge = await server.werkzeuge();
  for (const [werkzeug, widgetId] of Object.entries(WIDGET_DES_WERKZEUGS)) {
    const aktuelleAdresse = genannteAdresse(werkzeuge, werkzeug);
    const { result: gelesen } = await server.lies(aktuelleAdresse);
    const [aktuell] = gelesen.contents;
    assert.equal(adresseMitKennung(widgetId, aktuell.text), aktuelleAdresse, `${widgetId}: die aktuelle Adresse liefert das Widget`);
    for (const kennung of ["v68", FREMDE_KENNUNG]) {
      const uri = `ui://hermes/${widgetId}/${kennung}.html`;
      const antwort = await server.lies(uri);
      assert.deepEqual(antwort.result?.contents, [{ ...aktuell, uri }], `${uri} liefert text, mimeType und _meta der aktuellen Adresse`);
    }
  }
});

test("Widget-Adresse: ein unbekannter Widget-Name bleibt not found", async (t) => {
  const server = await widgetServer(t);
  for (const widgetId of ["unbekannt", "constructor"]) {
    const antwort = await server.lies(`ui://hermes/${widgetId}/v68.html`);
    assert.equal(antwort.error?.code, NICHT_GEFUNDEN, `${widgetId}: Fehlercode`);
    assert.match(antwort.error.message, /not found/, `${widgetId}: Meldung`);
    assert.equal(antwort.result, undefined, `${widgetId}: kein Inhalt`);
  }
});

const BASELINE_BYTES_A941D23 = {
  [WIDGET_AGENT_STATUS]: 214943,
  [WIDGET_MY_NUMBER]: 213294,
  [WIDGET_CALLS]: 214450,
  [WIDGET_CALL]: 247763,
};
const BUDGET_FACTOR = 1.1;

test("S7(d) Groessenbudget: hoechstens +10% gegenueber der a941d23-Baseline (Bestandsgrenze 260KB fuer call.html bleibt gueltig)", async () => {
  const { ressourcen } = await angemeldeteWidgets();
  for (const widgetId of ALL_WIDGET_IDS) {
    const size = Buffer.byteLength(ressourcen[widgetId].html, "utf8");
    const budget = BASELINE_BYTES_A941D23[widgetId] * BUDGET_FACTOR;
    assert.ok(
      size <= budget,
      `${widgetId}: ${size} Byte ueberschreitet das Budget ${budget} Byte (Baseline ${BASELINE_BYTES_A941D23[widgetId]} * ${BUDGET_FACTOR})`,
    );
  }
});
