import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";

import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { findChrome } from "./widget-im-rahmen.js";
import { OHNE_CHROMIUM, zeigeKarten } from "./widget-schmal-messen.mjs";

const chrome = findChrome();
const OPTIONS = { skip: chrome ? false : OHNE_CHROMIUM, timeout: 300000 };
const WIDGETS = await ausgelieferteWidgets();
const BREITEN = [320, 420];
const THEMEN = ["light", "dark"];
const SPRACHE = "en";
const ANRUF = "call_streifen_1";
const NUMMER = "+492115550142";
const GEGLIEDERT = "+49 211 555 01 42";
const AUFTRAG = "Termin vereinbaren.";
const EMPFAENGER = "Zahnarztpraxis Dr. Mustermann";
const MINDESTABSTAND_PX = 12;
const MINDESTZEILEN_TITEL = 3;
const GESPRAECH = [
  { role: "agent", text: "Hello, I am an AI calling on behalf of Antonio." },
  { role: "counterparty", text: "Yes, go ahead." },
];

function werkzeuge() {
  const handler = new Map();
  registerTools(
    { registerTool: (name, _konfig, fn) => handler.set(name, fn), registerResource() {} },
    mitTexterzeugung({ identity: null, scopedTenant: "tenant-streifen", language: SPRACHE }),
  );
  return handler;
}

async function mitGateway(antwort, fn) {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(antwort));
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${String(server.address().port)}`;
  try {
    return await fn();
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    server.closeAllConnections();
    await new Promise((fertig) => server.close(fertig));
  }
}

async function werkzeugergebnis(werkzeug, gatewayAntwort, argumente) {
  const ergebnis = await mitGateway(gatewayAntwort, () => werkzeuge().get(werkzeug)({ language: SPRACHE, ...argumente }));
  assert.notEqual(ergebnis.isError, true, `${werkzeug} antwortet ohne Fehler: ${JSON.stringify(ergebnis.content)}`);
  return { content: ergebnis.content, structuredContent: ergebnis.structuredContent, _meta: { ...ergebnis._meta, "hermes/locale": SPRACHE } };
}

const angerufen = () =>
  werkzeugergebnis(
    "place_call",
    { callId: ANRUF, to: NUMMER, objective: AUFTRAG, startedAt: "2026-12-24T10:00:00.000Z" },
    { to: NUMMER, objective: AUFTRAG, opening_sentence: AUFTRAG, recipient_name: EMPFAENGER },
  );

const ANRUF_IM_GATEWAY = { id: ANRUF, direction: "outbound", to: NUMMER, goal: AUFTRAG, startedAt: "2026-12-24T10:00:00.000Z", answeredAt: "2026-12-24T10:00:06.000Z" };

const imGespraech = () => werkzeugergebnis("get_call_status", { ...ANRUF_IM_GATEWAY, status: "active", transcript: GESPRAECH }, { call_id: ANRUF });

const BEENDET = {
  ...ANRUF_IM_GATEWAY,
  status: "completed",
  endedAt: "2026-12-24T10:02:06.000Z",
  transcript: GESPRAECH,
  summary: "The appointment on Thursday at 10 am is confirmed.",
  result: { reached: "person", counterpartyAnswer: null, nextSteps: [] },
};
const beendet = () => werkzeugergebnis("get_call_status", BEENDET, { call_id: ANRUF });
const ergebnis = () => werkzeugergebnis("get_call_result", BEENDET, { call_id: ANRUF });

const MIT_LANGEM_TITEL = "beim Wählen ohne Transkript";
const IM_ENDZUSTAND = "im Endzustand mit Ergebnis";

const ZUSTAENDE = {
  "beim Wählen ohne Transkript": async () => ({ werkzeugergebnis: await angerufen() }),
  "im Gespräch mit zwei Transkriptzeilen": async () => ({ werkzeugergebnis: await angerufen(), antworten: { get_call_status: await imGespraech() } }),
  [IM_ENDZUSTAND]: async () => ({
    werkzeugergebnis: await angerufen(),
    antworten: { get_call_status: await beendet(), get_call_result: await ergebnis() },
  }),
};

const LINIEN_UND_KNOPF_IM_GLASFELD = `(doc) => {
  for (const a of doc.getAnimations()) if (Number.isFinite(a.effect?.getComputedTiming().endTime)) a.finish();
  const fenster = doc.defaultView;
  const sheet = doc.querySelector(".sheet");
  const inhalt = doc.querySelector(".inhalt");
  const sichtbar = (el) => {
    const stil = fenster.getComputedStyle(el);
    const k = el.getBoundingClientRect();
    return stil.display !== "none" && stil.visibility !== "hidden" && Number(stil.opacity) > 0 && k.width > 0 && k.height > 0;
  };
  const strich = (stil, seite) => parseFloat(stil["border" + seite + "Width"]) > 0 && stil["border" + seite + "Style"] !== "none" && !/rgba\\([^)]*,\\s*0\\)|transparent/.test(stil["border" + seite + "Color"]);
  const sichtbarImInhalt = (y) => y >= inhalt.getBoundingClientRect().top - 0.5 && y <= inhalt.getBoundingClientRect().bottom + 0.5;
  const leereMitLinie = [];
  const linien = [{ wo: "Oberkante des Glasfelds", y: sheet.getBoundingClientRect().top }];
  for (const el of sheet.querySelectorAll("*")) {
    if (!sichtbar(el)) continue;
    const stil = fenster.getComputedStyle(el);
    const k = el.getBoundingClientRect();
    const oben = strich(stil, "Top");
    const unten = strich(stil, "Bottom");
    if (!oben && !unten) continue;
    const name = el.tagName.toLowerCase() + (el.className ? "." + String(el.className).trim().split(/\\s+/).join(".") : "") + (el.dataset.row ? '[data-row="' + el.dataset.row + '"]' : "");
    if (el.textContent.trim() === "") leereMitLinie.push({ element: name, hoehe: Math.round(k.height) });
    if (el.closest("[data-cancel]")) continue;
    const imInhalt = inhalt.contains(el);
    if (oben && (!imInhalt || sichtbarImInhalt(k.top))) linien.push({ wo: "Oberkante von " + name, y: k.top });
    if (unten && (!imInhalt || sichtbarImInhalt(k.bottom))) linien.push({ wo: "Linie unter " + name, y: k.bottom });
  }
  const knopf = doc.querySelector("[data-cancel]");
  const fusszeile = doc.createRange();
  fusszeile.selectNodeContents(doc.querySelector(".fuss"));
  const fusszeileOben = Math.min(...[...fusszeile.getClientRects()].filter((x) => x.width > 0).map((x) => x.top));
  const fussOben = sichtbar(knopf) ? knopf.getBoundingClientRect().top : fusszeileOben;
  const darueber = linien.filter((l) => l.y <= fussOben + 0.5).sort((a, b) => b.y - a.y)[0];
  const titel = doc.querySelector(".kopf h1");
  const r = doc.createRange();
  r.selectNodeContents(titel);
  const titelZeilen = new Set([...r.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top))).size;
  const zeile = doc.querySelector('[data-row="lines"]');
  const zeilenStil = fenster.getComputedStyle(zeile);
  return {
    titel: titel.textContent.replace(/\\s+/g, " ").trim(),
    titelZeilen,
    knopfSichtbar: sichtbar(knopf),
    nummer: doc.querySelector("[data-number-display]").textContent,
    abstand: Math.round((fussOben - darueber.y) * 10) / 10,
    linieDarueber: darueber.wo,
    leereMitLinie,
    transkript: { sichtbar: sichtbar(zeile), text: zeile.textContent.replace(/\\s+/g, " ").trim(), linie: strich(zeilenStil, "Bottom") },
  };
}`;

async function messeAnrufkarte(zustand) {
  const host = await ZUSTAENDE[zustand]();
  const faelle = [];
  for (const breite of BREITEN) for (const thema of THEMEN) faelle.push({ html: WIDGETS.call, breite, theme: thema, geraet: thema, ...host });
  const gemessen = await zeigeKarten(chrome, faelle, LINIEN_UND_KNOPF_IM_GLASFELD);
  return gemessen.map((m, i) => ({ fall: `${zustand}, ${String(faelle[i].breite)} px, ${faelle[i].theme}`, ...m }));
}

test("Anrufkarte K1: Beim Wählen ohne Transkript zeigt das Glasfeld keine leere Zeile mit Trennlinie (320 und 420 px, hell und dunkel)", OPTIONS, async () => {
  const gemessen = await messeAnrufkarte(MIT_LANGEM_TITEL);
  for (const m of gemessen) {
    assert.equal(m.transkript.text, "", `${m.fall}: Vorbedingung, es gibt noch kein Transkript`);
    assert.deepEqual(m.leereMitLinie, [], `${m.fall}: Im Glasfeld steht kein leerer Streifen mit Linie, gefunden: ${JSON.stringify(m.leereMitLinie)}`);
  }
});

for (const zustand of Object.keys(ZUSTAENDE)) {
  test(`Anrufkarte K2: Bei langem Titel hält der Knopf „Cancel call“ (nach dem Anruf Nummer und Dauer) ${String(MINDESTABSTAND_PX)} px Abstand zur Linie darüber, ${zustand} (320 und 420 px, hell und dunkel)`, OPTIONS, async () => {
    const gemessen = await messeAnrufkarte(zustand);
    for (const m of gemessen) {
      if (zustand === MIT_LANGEM_TITEL) {
        assert.match(m.titel, /Zahnarztpraxis Dr\. Mustermann/, `${m.fall}: Vorbedingung, der Titel nennt den Empfänger`);
        assert.ok(m.titelZeilen >= MINDESTZEILEN_TITEL, `${m.fall}: Vorbedingung, der Titel läuft über mindestens ${String(MINDESTZEILEN_TITEL)} Zeilen, gemessen ${String(m.titelZeilen)}`);
      }
      const ende = zustand === IM_ENDZUSTAND;
      assert.equal(m.knopfSichtbar, !ende, `${m.fall}: Vorbedingung, der Knopf „Cancel call“ ist ${ende ? "nach dem Anruf ausgeblendet" : "sichtbar"}`);
      assert.equal(m.nummer, GEGLIEDERT, `${m.fall}: Vorbedingung, die Karte kennt die Nummer`);
      const unten = ende ? "von Nummer und Dauer unten in der Karte" : "des Knopfs „Cancel call“";
      assert.ok(
        m.abstand >= MINDESTABSTAND_PX,
        `${m.fall}: Zwischen „${m.linieDarueber}“ und der Oberkante ${unten} liegen mindestens ${String(MINDESTABSTAND_PX)} px, gemessen ${String(m.abstand)} px`,
      );
    }
  });
}

test("Anrufkarte K3: Kommt die erste Transkriptzeile, steht sie mit ihrer Trennlinie im Glasfeld (320 und 420 px, hell und dunkel)", OPTIONS, async () => {
  const gemessen = await messeAnrufkarte("im Gespräch mit zwei Transkriptzeilen");
  for (const m of gemessen) {
    assert.ok(m.transkript.sichtbar, `${m.fall}: Die Transkriptzeile ist sichtbar`);
    assert.match(m.transkript.text, /calling on behalf of Antonio/, `${m.fall}: Die Transkriptzeile zeigt das Gespräch, gezeigt: „${m.transkript.text}“`);
    assert.match(m.transkript.text, /Yes, go ahead\./, `${m.fall}: Die Transkriptzeile zeigt beide Zeilen, gezeigt: „${m.transkript.text}“`);
    assert.ok(m.transkript.linie, `${m.fall}: Unter der Transkriptzeile steht ihre Trennlinie`);
  }
});
