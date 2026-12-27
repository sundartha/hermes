import { beschriftungenFuer } from "../helpers/widget-beschriftungen-de-fr.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { CALL_ID, SZENARIEN, statusZu } from "./widget-anruffolge-attrappe.mjs";
import { decodePng, isHostGround, KARTE_MAX_PX } from "./widget-im-rahmen.js";
import { connect, launch } from "./widget-ladezeit-messen.mjs";

export const ZUSTAENDE = ["liste-leer", "liste-viele", "anruf-laufend"];
export const THEMEN = { hell: "light", dunkel: "dark" };
export const BREITEN = { schmal: 320, breit: 1200 };

const SPRACHE = "de";
const GASTGRUND = [255, 0, 255];
const HOST_HOEHE_PX = 1200;
const ANRUFE_VIELE = 40;
const ZEILEN_LAUFEND = 40;
const RUHE_FRAMES = 45;
const ECKE_PX = 30;
const BAND_PX = 6;
const KANTE_TOLERANZ_PX = 2;
const UEBERSTAND_TOLERANZ_PX = 1;
const DURCHSICHTIG = "rgba(0, 0, 0, 0)";
const ABSTAND_TOKEN = "--space-";

export const LANGE_GEGENSTELLE = "Haftpflichtversicherungsvertragsänderungsmitteilungsstelle GmbH";
export const LANGE_NUMMER = "+49 1512 345678939";
export const LANGE_ZUSAMMENFASSUNG = "Gesamtkostenabrechnungsvorschlagsbestätigung liegt vor und wurde besprochen.";

const SATZ = "Ich rufe wegen des Termins am Donnerstag an und möchte die Uhrzeit bestätigen.";

function vieleAnrufe() {
  return Array.from({ length: ANRUFE_VIELE }, (_, i) => ({
    direction: i % 2 ? "inbound" : "outbound",
    counterparty: i === 0 ? LANGE_GEGENSTELLE : i === 1 ? LANGE_NUMMER : `+49 30 5550${String(i).padStart(4, "0")}`,
    status: i % 7 === 3 ? "failed" : "completed",
    startedAt: `2026-11-${String((i % 28) + 1).padStart(2, "0")}T10:00:00Z`,
    result_summary: i === 2 ? LANGE_ZUSAMMENFASSUNG : `Anruf ${i + 1}: ${SATZ}`,
    result_pending: false,
    next_steps: i % 2 ? [{ who: "assistant", what: i === 1 ? LANGE_ZUSAMMENFASSUNG : SATZ, until: "2026-12-11" }] : [],
    no_next_steps: i % 2 === 0,
  }));
}

function laufenderAnruf() {
  const normale = Array.from({ length: ZEILEN_LAUFEND }, (_, i) => ({ role: i % 2 ? "counterparty" : "agent", text: SATZ }));
  const zeilen = [...normale.slice(0, 10), ...SZENARIEN.lang_de_320.zeilen, ...normale.slice(10)];
  return { ...SZENARIEN.lang_de_320, waehlenS: 0, gespraechS: 3600, zeilen };
}

const ZUSTAND = {
  "liste-leer": { widget: "calls", ergebnis: () => ({ calls: [] }), bereit: "liste-leer" },
  "liste-viele": { widget: "calls", ergebnis: () => ({ calls: vieleAnrufe() }), bereit: "liste-viele", scrollt: ".liste" },
  "anruf-laufend": { widget: "call", ergebnis: () => ({ call_id: CALL_ID, ...statusZu(laufenderAnruf(), 0, "weiter") }), bereit: "anruf-laufend", scrollt: ".inhalt" },
};

let widgets = null;

export async function ausgeliefert(zustand) {
  widgets ??= ausgelieferteWidgets();
  const html = (await widgets)[ZUSTAND[zustand].widget];
  if (typeof html !== "string") throw new Error(`der MCP-Ressourcenpfad liefert kein Widget ${ZUSTAND[zustand].widget}`);
  return html;
}

export function mitBruch(html, css) {
  if (!html.includes("</head>")) throw new Error("das ausgelieferte HTML hat kein </head>");
  return html.replace("</head>", () => `<style>${css}</style></head>`);
}

const HOST_SKRIPT = `
const KONFIG = __KONFIG__;
const frame = document.getElementById("f");
let bericht = null;
let berichte = 0;
let geladen = false;
function send(message) { frame.contentWindow.postMessage(Object.assign({ jsonrpc: "2.0" }, message), "*"); }
function laufenderStatus() { return Object.assign({ call_id: KONFIG.callId }, KONFIG.ergebnis); }
window.addEventListener("message", (event) => {
  const m = event.data;
  if (event.source !== frame.contentWindow || !m || typeof m !== "object") return;
  if (m.method === "ui/initialize") send({ id: m.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "hermes-designregeln", version: "1.0.0" }, hostCapabilities: {}, hostContext: { theme: KONFIG.theme, locale: KONFIG.locale } } });
  if (m.method === "ui/notifications/initialized") send({ method: "ui/notifications/tool-result", params: { structuredContent: KONFIG.ergebnis, _meta: KONFIG.meta } });
  if (m.method === "tools/call" && m.params.name === "get_call_status") send({ id: m.id, result: { structuredContent: laufenderStatus(), content: [] } });
  else if (m.method === "tools/call") send({ id: m.id, error: { code: -32601, message: "im Zustand nicht vorgesehen" } });
  if (m.method === "ui/notifications/size-changed" && m.params && m.params.height > 0) {
    frame.style.height = m.params.height + "px";
    bericht = { width: m.params.width, height: m.params.height };
    berichte += 1;
  }
});
frame.addEventListener("load", () => { geladen = true; });
function bereit(doc) {
  const zahl = doc.querySelector('[data-kopf="zahl"]');
  if (KONFIG.bereit === "liste-leer") return Boolean(zahl && zahl.textContent.trim());
  if (KONFIG.bereit === "liste-viele") return Boolean(zahl && zahl.textContent.trim()) && doc.querySelectorAll(".liste .row").length === KONFIG.anzahl;
  return doc.querySelectorAll('[data-row="lines"] .turn').length === KONFIG.anzahl;
}
function endlicheAnimationLaeuft(doc) {
  return doc.getAnimations().some((a) => a.playState === "running" && Number.isFinite(a.effect.getComputedTiming().endTime));
}
function stimmig(doc) {
  return bericht && doc.body.scrollHeight === bericht.height && frame.getBoundingClientRect().height === bericht.height;
}
window.hermesDesignregelnRuhig = () => new Promise((fertig) => {
  let stand = "";
  let ruhig = 0;
  const pruefe = () => {
    const doc = geladen && frame.contentDocument;
    const jetzt = doc && doc.body ? [berichte, doc.body.scrollHeight].join("/") : "";
    const ok = Boolean(doc && doc.body) && bereit(doc) && !endlicheAnimationLaeuft(doc) && stimmig(doc);
    ruhig = ok && jetzt === stand ? ruhig + 1 : 0;
    stand = jetzt;
    if (ruhig >= KONFIG.ruheFrames) fertig(JSON.stringify(bericht));
    else requestAnimationFrame(pruefe);
  };
  requestAnimationFrame(pruefe);
});
frame.srcdoc = new TextDecoder().decode(Uint8Array.from(atob(KONFIG.quelle), (c) => c.charCodeAt(0)));
`;

const MESSUNG = `(() => {
  const frame = document.getElementById("f");
  const doc = frame.contentDocument;
  const win = doc.defaultView;
  const karte = doc.querySelector(".w");
  const kbox = karte.getBoundingClientRect();
  const name = (el) => {
    const klasse = (el.getAttribute("class") || "").trim().split(/\\s+/).filter(Boolean).join(".");
    const feld = el.getAttribute("data-field");
    return el.tagName.toLowerCase() + (klasse ? "." + klasse : "") + (feld ? '[data-field="' + feld + '"]' : "");
  };
  const sichtbar = [karte, ...karte.querySelectorAll("*")].filter((el) => el.getClientRects().length > 0 && !el.closest("svg, canvas, .szene, .slot-hidden"));
  const SEITEN = ["top", "right", "bottom", "left"];
  const elemente = sichtbar.map((el) => {
    const cs = win.getComputedStyle(el);
    const map = el.computedStyleMap();
    const box = el.getBoundingClientRect();
    const farben = { color: cs.color, "background-color": cs.backgroundColor };
    for (const seite of SEITEN) {
      if (parseFloat(cs.getPropertyValue("border-" + seite + "-width")) > 0) farben["border-" + seite + "-color"] = cs.getPropertyValue("border-" + seite + "-color");
    }
    const abstaende = {};
    for (const art of ["padding", "margin"]) {
      for (const seite of SEITEN) {
        const prop = art + "-" + seite;
        const wert = map.get(prop);
        abstaende[prop] = wert && wert.constructor.name === "CSSKeywordValue" && wert.value === "auto" ? "auto" : cs.getPropertyValue(prop);
      }
    }
    abstaende["row-gap"] = cs.rowGap;
    abstaende["column-gap"] = cs.columnGap;
    return { name: name(el), karte: el === karte, farben, abstaende, links: box.left, rechts: box.right, scrollBreite: el.scrollWidth, clientBreite: el.clientWidth };
  });
  const namen = new Set();
  const sammle = (regeln) => {
    for (const regel of regeln) {
      if (regel.style) for (const prop of regel.style) if (prop.startsWith("--")) namen.add(prop);
      if (regel.cssRules) sammle(regel.cssRules);
    }
  };
  for (const blatt of doc.styleSheets) sammle(blatt.cssRules);
  const probe = doc.createElement("span");
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  karte.appendChild(probe);
  const tokens = {};
  for (const token of namen) {
    const roh = win.getComputedStyle(karte).getPropertyValue(token).trim();
    const eintrag = { roh };
    if (roh && CSS.supports("color", roh)) {
      probe.style.color = "var(" + token + ")";
      eintrag.farbe = win.getComputedStyle(probe).color;
    }
    if (roh && token.startsWith(${JSON.stringify(ABSTAND_TOKEN)})) {
      probe.style.paddingLeft = "var(" + token + ")";
      eintrag.abstand = win.getComputedStyle(probe).paddingLeft;
    }
    tokens[token] = eintrag;
  }
  probe.remove();
  const scrollt = ${"__SCROLLT__"};
  const ziel = scrollt ? doc.querySelector(scrollt) : null;
  const scroll = ziel ? { selektor: scrollt, scrollHoehe: ziel.scrollHeight, clientHoehe: ziel.clientHeight, overflowY: win.getComputedStyle(ziel).overflowY } : scrollt ? { selektor: scrollt, fehlt: true } : null;
  const rahmen = frame.getBoundingClientRect();
  return JSON.stringify({ karte: { name: name(karte), hoehe: kbox.height, links: kbox.left, rechts: kbox.right }, elemente, tokens, scroll, rahmen: { breite: rahmen.width, hoehe: rahmen.height } });
})()`;

function hostSeite(html, { zustand, thema, breite }) {
  const def = ZUSTAND[zustand];
  const ergebnis = def.ergebnis();
  const meta = def.widget === "call" ? { "hermes/locale": SPRACHE, "hermes/labels": beschriftungenFuer(SPRACHE) } : { "hermes/locale": SPRACHE };
  const anzahl = def.widget === "call" ? ergebnis.last_transcript_lines.length : ergebnis.calls.length;
  const konfig = {
    quelle: Buffer.from(html).toString("base64"),
    theme: THEMEN[thema],
    locale: SPRACHE,
    meta,
    ergebnis,
    anzahl,
    bereit: def.bereit,
    callId: CALL_ID,
    ruheFrames: RUHE_FRAMES,
  };
  const skript = HOST_SKRIPT.replace("__KONFIG__", () => JSON.stringify(konfig).replaceAll("<", "\\u003c"));
  const schema = THEMEN[thema];
  return `<!doctype html><html style="color-scheme:${schema}"><body style="margin:0;background:rgb(${GASTGRUND.join(",")})">
<iframe id="f" style="display:block;border:0;width:${breite}px;height:10px;color-scheme:${schema}"></iframe>
<script>${skript}</script></body></html>`;
}

async function auswerten(send, sessionId, ausdruck) {
  const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: ausdruck, returnByValue: true, awaitPromise: true }, sessionId);
  if (exceptionDetails) throw new Error(exceptionDetails.exception ? exceptionDetails.exception.description : exceptionDetails.text);
  return result.value;
}

export async function messe(chrome, { zustand, thema, breite: breitenName, html: eigenes }) {
  const html = eigenes ?? (await ausgeliefert(zustand));
  const breite = BREITEN[breitenName];
  const browser = launch(chrome);
  let client;
  try {
    client = connect(await browser.endpoint);
    await client.opened;
    const { send } = client;
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Emulation.setDeviceMetricsOverride", { width: breite, height: HOST_HOEHE_PX, deviceScaleFactor: 1, mobile: false }, sessionId);
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: THEMEN[thema] }] }, sessionId);
    await send("Runtime.enable", {}, sessionId);
    const seite = hostSeite(html, { zustand, thema, breite });
    await send("Page.navigate", { url: `data:text/html;base64,${Buffer.from(seite).toString("base64")}` }, sessionId);
    await auswerten(send, sessionId, "new Promise((fertig) => { const warte = () => (window.hermesDesignregelnRuhig ? fertig(true) : requestAnimationFrame(warte)); warte(); })");
    const bericht = JSON.parse(await auswerten(send, sessionId, "window.hermesDesignregelnRuhig()"));
    const gemessen = JSON.parse(await auswerten(send, sessionId, MESSUNG.replace("__SCROLLT__", JSON.stringify(ZUSTAND[zustand].scrollt ?? null))));
    const { breite: rahmenBreite, hoehe: rahmenHoehe } = gemessen.rahmen;
    const shot = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: rahmenBreite, height: rahmenHoehe, scale: 1 } }, sessionId);
    return { zustand, thema, breitenName, breite, bericht, ...gemessen, foto: decodePng(Buffer.from(shot.data, "base64")) };
  } finally {
    await browser.stop(client && client.send);
    if (client) client.close();
  }
}

const kontext = (m, regel) => `${m.zustand}, ${m.thema}, ${m.breitenName} (${m.breite} px), Regel ${regel}`;

export function regelHoehe(m) {
  const befunde = [];
  const melde = (text) => befunde.push(`${kontext(m, "Höhe")}: ${text}`);
  const hoehe = m.bericht ? m.bericht.height : 0;
  if (!(hoehe > 0 && hoehe <= KARTE_MAX_PX)) melde(`gemeldete Höhe ${hoehe} px nicht in 1 bis ${KARTE_MAX_PX} px`);
  if (m.karte.hoehe > KARTE_MAX_PX) melde(`${m.karte.name} ist ${m.karte.hoehe} px hoch, höchstens ${KARTE_MAX_PX} px`);
  if (m.scroll && m.scroll.fehlt) melde(`${m.scroll.selektor} fehlt`);
  else if (m.scroll) {
    const { selektor, scrollHoehe, clientHoehe, overflowY } = m.scroll;
    if (!(scrollHoehe > clientHoehe)) melde(`${selektor} scrollt nicht intern: scrollHeight ${scrollHoehe} px, clientHeight ${clientHoehe} px`);
    if (!["auto", "scroll"].includes(overflowY)) melde(`${selektor} hat overflow-y ${overflowY} statt auto oder scroll`);
  }
  return befunde;
}

function gastgrundImBand(bild) {
  const funde = [];
  const pruefe = (x, y, kante) => {
    if (isHostGround(bild.at(x, y))) funde.push(`Gastgrund im Band ${kante} bei ${x},${y}`);
  };
  for (let y = ECKE_PX; y < bild.height - ECKE_PX; y += 1) {
    for (let x = 0; x < BAND_PX; x += 1) {
      pruefe(x, y, "links");
      pruefe(bild.width - 1 - x, y, "rechts");
    }
  }
  for (let x = ECKE_PX; x < bild.width - ECKE_PX; x += 1) {
    for (let y = 0; y < BAND_PX; y += 1) {
      pruefe(x, y, "oben");
      pruefe(x, bild.height - 1 - y, "unten");
    }
  }
  return funde.slice(0, 3);
}

function rechteKante(bild) {
  const zeile = Math.floor(bild.height / 2);
  let kante = 0;
  for (let x = 0; x < bild.width; x += 1) if (!isHostGround(bild.at(x, zeile))) kante = x + 1;
  return kante;
}

export function regelFremdflaeche(m) {
  const bild = m.foto;
  const funde = [];
  if (bild.width !== m.breite) funde.push(`Foto ${bild.width} px breit statt Rahmen ${m.breite} px`);
  const kante = rechteKante(bild);
  if (kante < m.breite - KANTE_TOLERANZ_PX) funde.push(`Karte endet in der mittleren Zeile bei ${kante} px statt am Rand ${m.breite} px`);
  const ecken = [[0, 0], [bild.width - 1, 0], [0, bild.height - 1], [bild.width - 1, bild.height - 1]];
  for (const [x, y] of ecken) if (!isHostGround(bild.at(x, y))) funde.push(`Ecke ${x},${y} zeigt ${bild.at(x, y).join(",")} statt des Gastgrunds`);
  funde.push(...gastgrundImBand(bild));
  const gemeldet = m.bericht ? m.bericht.width : 0;
  if (gemeldet !== m.breite) funde.push(`gemeldete Breite ${gemeldet} px statt Rahmenbreite ${m.breite} px`);
  return funde.map((text) => `${kontext(m, "Fremdfläche")}: ${text}`);
}

export function regelFarben(m) {
  const erlaubt = new Set([DURCHSICHTIG, ...Object.values(m.tokens).map((t) => t.farbe).filter(Boolean)]);
  const befunde = [];
  for (const el of m.elemente) {
    for (const [prop, wert] of Object.entries(el.farben)) {
      if (!erlaubt.has(wert)) befunde.push(`${kontext(m, "Farben")}: ${el.name} ${prop} ${wert} ist kein Token im Thema ${m.thema}`);
    }
  }
  return befunde;
}

export function regelAbstaende(m) {
  const skala = new Set(Object.entries(m.tokens).filter(([name, t]) => name.startsWith(ABSTAND_TOKEN) && t.abstand).map(([, t]) => Math.abs(parseFloat(t.abstand))));
  const befunde = [];
  for (const el of m.elemente) {
    for (const [prop, wert] of Object.entries(el.abstaende)) {
      if (wert === "0px" || wert === "normal" || wert === "auto") continue;
      if (!skala.has(Math.abs(parseFloat(wert)))) befunde.push(`${kontext(m, "Abstände")}: ${el.name} ${prop} ${wert} ist kein Wert eines Tokens ${ABSTAND_TOKEN}…`);
    }
  }
  return befunde;
}

export function regelUeberlauf(m) {
  const befunde = [];
  const melde = (text) => befunde.push(`${kontext(m, "Überlauf")}: ${text}`);
  for (const el of m.elemente.filter((eintrag) => !eintrag.karte)) {
    const links = m.karte.links - el.links;
    const rechts = el.rechts - m.karte.rechts;
    if (links > UEBERSTAND_TOLERANZ_PX) melde(`${el.name} ragt ${links} px links über die Karte`);
    if (rechts > UEBERSTAND_TOLERANZ_PX) melde(`${el.name} ragt ${rechts} px rechts über die Karte`);
    const innen = el.scrollBreite - el.clientBreite;
    if (innen > UEBERSTAND_TOLERANZ_PX) melde(`${el.name} läuft innen ${innen} px über (scrollWidth ${el.scrollBreite}, clientWidth ${el.clientBreite})`);
  }
  return befunde;
}

export const REGELN = {
  "Höhe": regelHoehe,
  "Fremdfläche": regelFremdflaeche,
  "Farben": regelFarben,
  "Abstände": regelAbstaende,
  "Überlauf": regelUeberlauf,
};

export function alleBefunde(messung) {
  return Object.fromEntries(Object.entries(REGELN).map(([regel, pruefe]) => [regel, pruefe(messung)]));
}
