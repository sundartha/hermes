import { createServer } from "node:http";

import { connect, launch } from "./widget-ladezeit-messen.mjs";

const FERTIG = "hermesKarteGemessen";
const HOEHE = 1200;
const RUHE_MS = 300;
const PROTOKOLL = "2026-01-26";

export const OHNE_CHROMIUM = "kein Chromium gefunden (CHROME_BIN setzen)";

function gastseite(fall, messung) {
  const hostContext = fall.theme === undefined ? {} : { theme: fall.theme };
  const wurzel = fall.theme === undefined ? "" : ` style="color-scheme:${fall.theme}"`;
  return `<!doctype html><html${wurzel}><body style="margin:0"><iframe id="f" style="display:block;border:0;width:${String(fall.breite)}px;height:${String(HOEHE)}px"></iframe><script>
const messe = ${messung};
const frame = document.getElementById("f");
const ergebnis = ${JSON.stringify(fall.werkzeugergebnis ?? null)};
const nachrichten = ${JSON.stringify(fall.nachrichten ?? [])};
const schaltenAuf = ${JSON.stringify(fall.schaltenAuf ?? null)};
const antworten = ${JSON.stringify(fall.antworten ?? {})};
const offen = new Set(Object.keys(antworten));
let begonnen = false;
let meldungWartet = false;
function senden(nachricht) { frame.contentWindow.postMessage(Object.assign({ jsonrpc: "2.0" }, nachricht), "*"); }
function nachZweiBildern(fn) { requestAnimationFrame(() => requestAnimationFrame(fn)); }
async function gemessen() {
  try {
    return JSON.stringify({ wert: await messe(frame.contentDocument) });
  } catch (fehler) {
    return JSON.stringify({ messfehler: String(fehler && fehler.stack || fehler) });
  }
}
function melden() {
  meldungWartet = offen.size > 0;
  if (meldungWartet) return;
  frame.contentDocument.fonts.ready.then(() => setTimeout(() => nachZweiBildern(async () => window.${FERTIG}(await gemessen())), ${String(RUHE_MS)}));
}
window.addEventListener("message", (event) => {
  const m = event.data;
  if (!m || typeof m !== "object") return;
  if (m.method === "tools/call" && m.params && Object.hasOwn(antworten, m.params.name)) {
    senden({ id: m.id, result: antworten[m.params.name] });
    offen.delete(m.params.name);
    if (meldungWartet) melden();
    return;
  }
  if (m.method === "ui/initialize") senden({ id: m.id, result: { protocolVersion: "${PROTOKOLL}", hostInfo: { name: "attrappe", version: "0" }, hostCapabilities: {}, hostContext: ${JSON.stringify(hostContext)} } });
  if (m.method !== "ui/notifications/initialized" || begonnen) return;
  begonnen = true;
  nachZweiBildern(() => {
    if (ergebnis) senden({ method: "ui/notifications/tool-result", params: ergebnis });
    for (const nachricht of nachrichten) senden(nachricht);
    if (schaltenAuf) {
      document.documentElement.style.colorScheme = schaltenAuf;
      senden({ method: "ui/notifications/host-context-changed", params: { theme: schaltenAuf } });
    }
    melden();
  });
});
frame.src = "widget";
</script></body></html>`;
}

function bediene(faelle, messung) {
  const server = createServer((anfrage, antwort) => {
    const treffer = /^\/(\d+)\/(widget)?$/.exec(anfrage.url ?? "");
    const fall = treffer ? faelle[Number(treffer[1])] : undefined;
    const seite = fall === undefined ? null : treffer[2] ? fall.html : gastseite(fall, messung);
    antwort.writeHead(seite === null ? 404 : 200, { "content-type": "text/html; charset=utf-8" });
    antwort.end(seite ?? "");
  });
  const port = new Promise((fertig) => server.listen(0, "127.0.0.1", () => fertig(server.address().port)));
  return {
    port,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

async function messungMitEingaben({ send, nextBinding }, sessionId, begonnen) {
  let meldung = nextBinding();
  await begonnen();
  for (;;) {
    const { eingabe, ...gemessen } = JSON.parse(await meldung);
    if (!eingabe) return gemessen;
    meldung = nextBinding();
    for (const [methode, werte] of eingabe) await send(methode, werte, sessionId);
    await send("Runtime.evaluate", { expression: "window.eingabeAngekommen()" }, sessionId);
  }
}

async function einFall({ send, nextBinding }, url, fall) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Emulation.setDeviceMetricsOverride", { width: fall.breite, height: HOEHE, deviceScaleFactor: 1, mobile: false }, sessionId);
  const features = [
    { name: "prefers-color-scheme", value: fall.geraet },
    { name: "prefers-reduced-motion", value: fall.bewegung },
  ].filter((merkmal) => merkmal.value);
  if (features.length > 0) await send("Emulation.setEmulatedMedia", { features }, sessionId);
  if (fall.zeitzone) await send("Emulation.setTimezoneOverride", { timezoneId: fall.zeitzone }, sessionId);
  await send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
  if (fall.finger) await send("Emulation.setTouchEmulationEnabled", { enabled: true }, sessionId);
  await send("Runtime.enable", {}, sessionId);
  await send("Runtime.addBinding", { name: FERTIG }, sessionId);
  const { wert, messfehler } = await messungMitEingaben({ send, nextBinding }, sessionId, () => send("Page.navigate", { url }, sessionId));
  await send("Target.closeTarget", { targetId });
  if (messfehler) throw new Error(`Die Messung in der Karte ist gescheitert: ${messfehler}`);
  return wert;
}

export async function zeigeKarten(chrome, faelle, messung) {
  const server = bediene(faelle, messung);
  const port = await server.port;
  const browser = launch(chrome);
  let client;
  try {
    client = connect(await browser.endpoint);
    await client.opened;
    const ergebnisse = [];
    for (const [i, fall] of faelle.entries()) {
      ergebnisse.push(await einFall(client, `http://127.0.0.1:${String(port)}/${String(i)}/`, fall));
    }
    return ergebnisse;
  } finally {
    await browser.stop(client && client.send);
    if (client) client.close();
    server.close();
  }
}

export const LAUFENDE_ANIMATIONEN = `(doc) => doc.getAnimations().map((a) => a.animationName ?? a.transitionProperty ?? "ohne Namen")`;

export const FARBE_DER_KARTE = `(doc) => {
  const stil = doc.defaultView.getComputedStyle(doc.querySelector(".w"));
  return { hintergrund: stil.backgroundColor, text: stil.color };
}`;

export const FARBTOKENS_DER_KARTE = `(doc) => {
  const namen = new Set();
  const sammle = (regeln) => {
    for (const regel of regeln) {
      if (regel.cssRules) sammle(regel.cssRules);
      if (regel.selectorText !== ".w") continue;
      for (const name of regel.style) if (name.startsWith("--")) namen.add(name);
    }
  };
  for (const blatt of doc.styleSheets) sammle(blatt.cssRules);
  const karte = doc.querySelector(".w");
  const probe = doc.createElement("i");
  karte.appendChild(probe);
  const tokens = {};
  for (const name of namen) {
    probe.style.backgroundColor = "var(" + name + ")";
    const [r, g, b, a] = (doc.defaultView.getComputedStyle(probe).backgroundColor.match(/[\\d.]+/g) || []).map(Number);
    const hex = "#" + [r, g, b].map((k) => k.toString(16).padStart(2, "0")).join("");
    tokens[name] = a === undefined ? hex : "rgba(" + [r, g, b, a].join(",") + ")";
  }
  probe.remove();
  return tokens;
}`;

const BREITE_DER_TOKENS = 420;

export async function farbtokensJeKarte(chrome, karten, thema) {
  const ids = Object.keys(karten);
  const faelle = ids.map((id) => ({ html: karten[id], breite: BREITE_DER_TOKENS, theme: thema, geraet: thema }));
  const gemessen = await zeigeKarten(chrome, faelle, FARBTOKENS_DER_KARTE);
  return Object.fromEntries(ids.map((id, i) => [id, new Map(Object.entries(gemessen[i]))]));
}
