import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

import { registerTools } from "../../src/mcp/mcp-tools.js";
import { STATUSFELDER } from "../helpers/statusfelder.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { BESCHRIFTUNGEN_DE } from "../helpers/widget-beschriftungen-de-fr.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { connect, launch } from "./widget-ladezeit-messen.mjs";

const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : "kein Chromium gefunden (CHROME_BIN setzen)", timeout: 120000 };
const STATUS = (await ausgelieferteWidgets())["agent-status"];
const HANDY_BREITE = 320;
const RAND_TOLERANZ = 0.5;
const FERTIG = "hermesStatuszeileGemessen";
const KONTAKT = "kontakt@sundartha.com";
const BEREIT = /\bready\b|\bbereit\b/i;

const ALTE_UEBERSETZUNG = Object.freeze({ "Hermes is": "Hermes ist", "ready.": "bereit." });

const ZEILEN = Object.freeze({
  verbraucht: `Active · Number +4930123456 · No minutes · Next: manage plan, card and invoices under “Your subscription” · Contact: ${KONTAKT}`,
  beendet: `Ended · No number · No minutes · Next: choose a new plan under “Your subscription” · Contact: ${KONTAKT}`,
  ohneNummer: `No plan · No number · No minutes · Next: choose a plan under “Your subscription” · Contact: ${KONTAKT}`,
  beendetDe: `Beendet · Keine Nummer · Keine Minuten · Nächster Schritt: unter „Dein Abo“ einen neuen Tarif wählen · Kontakt: ${KONTAKT}`,
  lang:
    "Zahlung offen · Nummer +4930123456 · Keine Minuten · Nächster Schritt: offene Rechnung unter „Dein Abo“ bezahlen · " +
    "Kontakt: kundenservice.abrechnung.vertragsangelegenheiten@beispielunternehmen-mit-sehr-langem-firmennamen.de",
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

async function agentStatus(sprache, statusLine, nummer) {
  const state = {
    agent: { number: nummer, owner: "Antonio" },
    usage: { calls: 19, planUsagePercent: 100, callsThisMonth: 3 },
    settings: { allowSummaries: true, allowPersonalData: false, allowBankData: false },
    ...STATUSFELDER,
    statusLine,
  };
  return mitGateway(state, () =>
    werkzeuge({ identity: null, scopedTenant: `tenant-${sprache}`, language: sprache }).get("get_agent_status")({ language: sprache }),
  );
}

async function werkzeugergebnis(sprache, statusLine, { nummer = null, beschriftungen } = {}) {
  const ergebnis = await agentStatus(sprache, statusLine, nummer);
  assert.equal(ergebnis.structuredContent.statusLine, statusLine, "get_agent_status liefert die Statuszeile des Servers");
  const meta = { ...ergebnis._meta, "hermes/locale": sprache, ...(beschriftungen ? { "hermes/labels": beschriftungen } : {}) };
  return { content: ergebnis.content, structuredContent: ergebnis.structuredContent, _meta: meta };
}

const MESSUNG = `function messe(doc) {
  const kasten = (el) => { const r = el.getBoundingClientRect(); return { links: r.left, rechts: r.right, breite: r.width, hoehe: r.height }; };
  const zeile = doc.querySelector('[data-mcp="statusLine"]');
  const sichtbar = Boolean(zeile) && doc.defaultView.getComputedStyle(zeile).display !== "none" && zeile.getBoundingClientRect().height > 0;
  return {
    zeile: zeile ? { text: zeile.textContent, sichtbar, kasten: kasten(zeile), ueberlauf: zeile.scrollWidth > zeile.clientWidth } : null,
    sichtbarerText: doc.body.innerText,
    schluessel: [...doc.querySelectorAll("[data-i18n]")].map((el) => el.getAttribute("data-i18n")),
    karte: kasten(doc.querySelector(".w")),
    seitenbreite: doc.documentElement.scrollWidth,
    rahmenbreite: document.getElementById("f").getBoundingClientRect().width,
  };
}`;

function gastseite(ergebnis, breite) {
  return `<!doctype html><html><body style="margin:0"><iframe id="f" style="border:0;width:${String(breite)}px;height:1100px"></iframe><script>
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

async function zeigeImRahmen(ergebnis, breite = HANDY_BREITE) {
  const server = createServer((anfrage, antwort) => {
    const seite = anfrage.url === "/widget" ? STATUS : anfrage.url === "/" ? gastseite(ergebnis, breite) : null;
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
    await send("Emulation.setDeviceMetricsOverride", { width: breite, height: 1200, deviceScaleFactor: 1, mobile: false }, sessionId);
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

function sagtNirgendsBereit(messung, wo) {
  assert.doesNotMatch(messung.sichtbarerText, BEREIT, `${wo}: im sichtbaren Text der Statuskarte steht „ready“ oder „bereit“`);
  const bereitSchluessel = messung.schluessel.filter((schluessel) => BEREIT.test(schluessel) || schluessel in ALTE_UEBERSETZUNG);
  assert.deepEqual(bereitSchluessel, [], `${wo}: die Statuskarte hat noch eine Beschriftung für „Hermes is ready.“`);
}

function zeigtZeile(messung, statusLine, wo) {
  assert.ok(messung.zeile, `${wo}: die Statuskarte hat keinen Platz für die Statuszeile des Servers ([data-mcp="statusLine"])`);
  assert.equal(messung.zeile.text, statusLine, `${wo}: die Statuskarte zeigt nicht die Statuszeile des Servers`);
  assert.equal(messung.zeile.sichtbar, true, `${wo}: die Statuszeile des Servers ist nicht sichtbar`);
}

const FAELLE = [
  ["verbrauchte Minuten", "en", ZEILEN.verbraucht, { nummer: "+4930123456" }],
  ["beendetes Abo", "en", ZEILEN.beendet, {}],
  ["fehlende Nummer", "en", ZEILEN.ohneNummer, {}],
  ["beendetes Abo, deutsch mit Beschriftungen", "de", ZEILEN.beendetDe, { beschriftungen: { ...BESCHRIFTUNGEN_DE, ...ALTE_UEBERSETZUNG } }],
];

for (const [name, sprache, statusLine, optionen] of FAELLE) {
  test(`#8784 K1: bei ${name} zeigt die Statuskarte die Zeile des Servers und sagt nirgends „ready“ oder „bereit“`, OPTIONS, async () => {
    const { nachher } = await zeigeImRahmen(await werkzeugergebnis(sprache, statusLine, optionen));
    zeigtZeile(nachher, statusLine, name);
    sagtNirgendsBereit(nachher, name);
  });
}

test("#8784 K3: bei einem Konto mit Abo, Nummer und Restminuten zeigt die Statuskarte ebenfalls die Zeile des Servers", OPTIONS, async () => {
  const { nachher } = await zeigeImRahmen(await werkzeugergebnis("en", STATUSFELDER.statusLine, { nummer: "+4930123456" }));
  zeigtZeile(nachher, STATUSFELDER.statusLine, "Abo mit Restminuten");
  sagtNirgendsBereit(nachher, "Abo mit Restminuten");
});

test("#8784: bevor das Werkzeugergebnis da ist, zeigt die Statuskarte keine Statuszeile und keinen Ersatztext wie „ready“", OPTIONS, async () => {
  const { vorher } = await zeigeImRahmen(await werkzeugergebnis("en", STATUSFELDER.statusLine, { nummer: "+4930123456" }));
  assert.ok(!vorher.zeile || (vorher.zeile.text === "" && vorher.zeile.sichtbar === false), "vor dem Ergebnis ist die Statuszeile leer und verborgen");
  sagtNirgendsBereit(vorher, "vor dem Ergebnis");
});

test("#8784 K4: eine lange Statuszeile mit langer Kontaktadresse bricht bei 320 px um und läuft nicht aus der Karte", OPTIONS, async () => {
  const { nachher } = await zeigeImRahmen(await werkzeugergebnis("de", ZEILEN.lang, { nummer: "+4930123456" }), HANDY_BREITE);
  zeigtZeile(nachher, ZEILEN.lang, "lange Zeile bei 320 px");
  const { zeile, karte, seitenbreite, rahmenbreite } = nachher;
  const befunde = [
    ...(seitenbreite > rahmenbreite ? [`Seite ${String(seitenbreite)} px breiter als der Rahmen ${String(rahmenbreite)} px`] : []),
    ...(zeile.kasten.rechts > karte.rechts + RAND_TOLERANZ ? [`Statuszeile endet bei ${String(zeile.kasten.rechts)} px, die Karte bei ${String(karte.rechts)} px`] : []),
    ...(zeile.kasten.links < karte.links - RAND_TOLERANZ ? ["Statuszeile beginnt links außerhalb der Karte"] : []),
    ...(zeile.ueberlauf ? ["Statuszeile ist abgeschnitten statt umgebrochen"] : []),
  ];
  assert.deepEqual(befunde, [], "die Statuszeile bleibt bei 320 px in der Karte");
});
