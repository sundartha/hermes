import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { registerTools } from "../../src/mcp-tools.js";
import {
  WIDGET_AGENT_STATUS,
  WIDGET_MY_NUMBER,
  WIDGET_CALLS,
  WIDGET_CALL,
  hasWidget,
  widgetHtml,
} from "../../src/ui/widget-catalog.ts";
import { legacySnapshotPglite } from "../mcp-draht-pfade.js";
import { widgetUriTeile } from "../mcp-vertrag-pruefung.js";
import { kindUmgebung } from "./kind-umgebung.mjs";

const ALL_WIDGET_IDS = [WIDGET_AGENT_STATUS, WIDGET_MY_NUMBER, WIDGET_CALLS, WIDGET_CALL];
const WIDGET_DES_WERKZEUGS = {
  place_call: WIDGET_CALL,
  get_agent_number: WIDGET_MY_NUMBER,
  list_calls: WIDGET_CALLS,
  get_agent_status: WIDGET_AGENT_STATUS,
};
const KIND = fileURLToPath(new URL("./widget-kennung-kind.mjs", import.meta.url));
const LADEFRIST_MS = 120_000;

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
      ressourcen[name] = { uri, lesen };
    },
  };
  registerTools(server, { uiHost: { enabled: true }, language: "en" });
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
  const draht = await legacySnapshotPglite({ MCP_UI_ENABLED: "true" }, { ressourcen: true });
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

function adressenImKind(zusatz = {}) {
  const lauf = spawnSync(process.execPath, [KIND], {
    encoding: "utf8",
    env: kindUmgebung({ NODE_ENV: "test", ...zusatz }),
    timeout: LADEFRIST_MS,
  });
  assert.equal(lauf.status, 0, lauf.stderr);
  return JSON.parse(lauf.stdout.split("\n").at(-1));
}

test("Widget-Kennung: ein geaendertes Zeichen im Aussehen der Anrufliste aendert nur die Adresse von calls", () => {
  const vorher = adressenImKind();
  const nachher = adressenImKind({ AUSSEHEN_CALLS_AENDERN: "1" });
  assert.notEqual(nachher[WIDGET_CALLS], vorher[WIDGET_CALLS], "calls bekommt mit anderen Bytes eine andere Adresse");
  for (const widgetId of [WIDGET_AGENT_STATUS, WIDGET_MY_NUMBER, WIDGET_CALL]) {
    assert.equal(nachher[widgetId], vorher[widgetId], `${widgetId} behaelt seine Adresse`);
  }
});

test("S1 hasWidget() kennt die vier Widgets und sonst keins", () => {
  assert.equal(hasWidget("kein-solches-widget"), false);
  for (const widgetId of ALL_WIDGET_IDS) assert.equal(hasWidget(widgetId), true, widgetId);
});

const BASELINE_BYTES_A941D23 = {
  [WIDGET_AGENT_STATUS]: 214943,
  [WIDGET_MY_NUMBER]: 213294,
  [WIDGET_CALLS]: 214450,
  [WIDGET_CALL]: 247763,
};
const BUDGET_FACTOR = 1.1;

test("S7(d) Groessenbudget: hoechstens +10% gegenueber der a941d23-Baseline (Bestandsgrenze 260KB fuer call.html bleibt gueltig)", () => {
  for (const widgetId of ALL_WIDGET_IDS) {
    const size = Buffer.byteLength(widgetHtml(widgetId), "utf8");
    const budget = BASELINE_BYTES_A941D23[widgetId] * BUDGET_FACTOR;
    assert.ok(
      size <= budget,
      `${widgetId}: ${size} Byte ueberschreitet das Budget ${budget} Byte (Baseline ${BASELINE_BYTES_A941D23[widgetId]} * ${BUDGET_FACTOR})`,
    );
  }
});
