import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { BESCHRIFTUNGEN_DE } from "../helpers/widget-beschriftungen-de-fr.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { connect, launch } from "./widget-ladezeit-messen.mjs";

const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : "kein Chromium gefunden (CHROME_BIN setzen)", timeout: 120000 };
const NUMMERNKARTE = (await ausgelieferteWidgets())["my-number"];
const BREITE = 320;
const FERTIG = "hermesNummernhinweisGemessen";
const NUMMER = "+492115550142";

const SATZ_EN = "At this number, Hermes takes calls for you and places calls on your behalf.";
const SATZ_DE = BESCHRIFTUNGEN_DE[SATZ_EN];

const STAND = Object.freeze({
  wirdEingerichtetEn: "Your number is being set up.",
  gescheitertEn: "We couldn't set up your number. We're on it and will get back to you.",
  wirdEingerichtetDe: "Deine Nummer wird eingerichtet.",
  gescheitertDe: "Wir konnten deine Nummer nicht einrichten. Wir kümmern uns darum und melden uns bei dir.",
});

function werkzeuge(kontext) {
  const handler = new Map();
  registerTools({ registerTool: (name, _konfig, fn) => handler.set(name, fn), registerResource() {} }, mitTexterzeugung(kontext));
  return handler;
}

async function mitGateway(state, fn) {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(state));
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn();
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    await new Promise((fertig) => server.close(fertig));
  }
}

async function werkzeugergebnis(sprache, number, numberStatusText) {
  const state = { agent: { number, owner: "Antonio", numberStatusText } };
  const ergebnis = await mitGateway(state, () =>
    werkzeuge({ identity: null, scopedTenant: `tenant-${sprache}`, language: sprache }).get("get_agent_number")({ language: sprache }),
  );
  assert.deepEqual(ergebnis.structuredContent, { number, numberStatusText }, "get_agent_number liefert Nummer und Nummernstand des Servers");
  const meta = { ...ergebnis._meta, "hermes/locale": sprache, ...(sprache === "de" ? { "hermes/labels": BESCHRIFTUNGEN_DE } : {}) };
  return { content: ergebnis.content, structuredContent: ergebnis.structuredContent, _meta: meta };
}

const MESSUNG = `function messe(doc) {
  const sichtbar = (el) => {
    if (!el) return false;
    const stil = doc.defaultView.getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return stil.display !== "none" && stil.visibility !== "hidden" && r.width > 0 && r.height > 0;
  };
  const hinweis = doc.querySelector(".hinweis");
  const stand = doc.querySelector('[data-mcp="numberStatusText"]');
  return {
    hinweisSichtbar: sichtbar(hinweis),
    stand: stand ? { text: stand.textContent, sichtbar: sichtbar(stand) } : null,
    sichtbarerText: doc.body.innerText,
  };
}`;

function gastseite(ergebnis) {
  return `<!doctype html><html><body style="margin:0"><iframe id="f" style="border:0;width:${String(BREITE)}px;height:1100px"></iframe><script>
${MESSUNG}
const frame = document.getElementById("f");
const ergebnis = ${JSON.stringify(ergebnis)};
let vorher = null;
function senden(nachricht) { frame.contentWindow.postMessage(Object.assign({ jsonrpc: "2.0" }, nachricht), "*"); }
function nachZweiBildern(fn) { requestAnimationFrame(() => requestAnimationFrame(fn)); }
window.addEventListener("message", (event) => {
  const m = event.data;
  if (!m || typeof m !== "object") return;
  if (m.method === "ui/initialize") senden({ id: m.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "attrappe", version: "0" }, hostCapabilities: {}, hostContext: {} } });
  if (m.method === "ui/notifications/initialized" && vorher === null) {
    nachZweiBildern(() => {
      vorher = messe(frame.contentDocument);
      senden({ method: "ui/notifications/tool-result", params: ergebnis });
      setTimeout(() => nachZweiBildern(() => window.${FERTIG}(JSON.stringify({ vorher, nachher: messe(frame.contentDocument) }))), 300);
    });
  }
});
frame.src = "/widget";
</script></body></html>`;
}

async function zeigeImRahmen(ergebnis) {
  const server = createServer((anfrage, antwort) => {
    const seite = anfrage.url === "/widget" ? NUMMERNKARTE : anfrage.url === "/" ? gastseite(ergebnis) : null;
    antwort.writeHead(seite === null ? 404 : 200, { "content-type": "text/html; charset=utf-8" });
    antwort.end(seite ?? "");
  });
  const port = await new Promise((fertig) => server.listen(0, "127.0.0.1", () => fertig(server.address().port)));
  const browser = launch(chrome);
  let client;
  try {
    client = connect(await browser.endpoint);
    await client.opened;
    const { send, nextBinding } = client;
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Emulation.setDeviceMetricsOverride", { width: BREITE, height: 1200, deviceScaleFactor: 1, mobile: false }, sessionId);
    await send("Runtime.enable", {}, sessionId);
    await send("Runtime.addBinding", { name: FERTIG }, sessionId);
    const fertig = nextBinding();
    await send("Page.navigate", { url: `http://127.0.0.1:${String(port)}/` }, sessionId);
    return JSON.parse(await fertig);
  } finally {
    await browser.stop(client && client.send);
    if (client) client.close();
    server.close();
    server.closeAllConnections();
  }
}

function sagtNichtAnrufeAnnehmen(messung, wo) {
  for (const satz of [SATZ_EN, SATZ_DE]) {
    assert.ok(!messung.sichtbarerText.includes(satz), `${wo}: die Nummernkarte sagt ohne Nummer, dass Hermes unter dieser Nummer Anrufe annimmt („${satz}“)`);
  }
}

const OHNE_NUMMER_MIT_STAND = [
  ["Nummer wird eingerichtet", "en", STAND.wirdEingerichtetEn],
  ["Nummer gescheitert", "en", STAND.gescheitertEn],
  ["Nummer wird eingerichtet, deutsch", "de", STAND.wirdEingerichtetDe],
  ["Nummer gescheitert, deutsch", "de", STAND.gescheitertDe],
];

for (const [name, sprache, stand] of OHNE_NUMMER_MIT_STAND) {
  test(`#8784 K2a: ${name}, ohne Nummer zeigt die Nummernkarte den Nummernstand des Servers statt des Satzes zu Anrufen`, OPTIONS, async () => {
    const { nachher } = await zeigeImRahmen(await werkzeugergebnis(sprache, null, stand));
    sagtNichtAnrufeAnnehmen(nachher, name);
    assert.ok(nachher.stand, `${name}: die Nummernkarte hat keinen Platz für den Nummernstand des Servers ([data-mcp="numberStatusText"])`);
    assert.equal(nachher.stand.text, stand, `${name}: die Nummernkarte zeigt nicht den Nummernstand des Servers`);
    assert.equal(nachher.stand.sichtbar, true, `${name}: der Nummernstand des Servers ist nicht sichtbar`);
    assert.equal(nachher.hinweisSichtbar, true, `${name}: das Glasfeld mit dem Nummernstand ist verborgen`);
  });
}

test("#8784 K2b: ohne Nummer und ohne Nummernstand ist das Glasfeld ganz verborgen, kein Satz und kein leerer Kasten", OPTIONS, async () => {
  const { nachher } = await zeigeImRahmen(await werkzeugergebnis("en", null, ""));
  sagtNichtAnrufeAnnehmen(nachher, "ohne Nummer und Stand");
  assert.equal(nachher.hinweisSichtbar, false, "ohne Nummer und ohne Nummernstand bleibt ein leeres Glasfeld (.hinweis) sichtbar");
});

for (const [sprache, satz] of [
  ["en", SATZ_EN],
  ["de", SATZ_DE],
]) {
  test(`#8784 K2c: mit Nummer zeigt die Nummernkarte den Satz zu Anrufen (${sprache}) und keinen Nummernstand`, OPTIONS, async () => {
    const { nachher } = await zeigeImRahmen(await werkzeugergebnis(sprache, NUMMER, ""));
    assert.equal(nachher.hinweisSichtbar, true, `mit Nummer ist das Glasfeld mit dem Satz zu Anrufen verborgen (${sprache})`);
    assert.ok(nachher.sichtbarerText.includes(satz), `mit Nummer fehlt der Satz zu Anrufen „${satz}“`);
    assert.ok(!nachher.stand || nachher.stand.sichtbar === false || nachher.stand.text === "", "mit Nummer zeigt die Karte einen Nummernstand");
  });
}

test("#8784: bevor das Werkzeugergebnis da ist, blitzt der Satz zu Anrufen nicht auf und das Glasfeld ist verborgen", OPTIONS, async () => {
  const { vorher } = await zeigeImRahmen(await werkzeugergebnis("en", NUMMER, ""));
  sagtNichtAnrufeAnnehmen(vorher, "vor dem Ergebnis");
  assert.equal(vorher.hinweisSichtbar, false, "vor dem Ergebnis ist das Glasfeld (.hinweis) sichtbar");
});
