import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { parsers } from "prettier/plugins/html";
import { ergebnisbestandAus } from "../helpers/anrufkarte-ergebniszeile.js";
import { schluesselbestandAus } from "../helpers/widget-schluesselbestand.js";
import { BESCHRIFTUNGEN, anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import { uebersetzungDerSeite } from "../helpers/widget-uebersetzung.js";
import { ausgelieferteWidgets, skriptbloecke } from "./hilfe-7235-widgets.js";

const WIDGET_LOCALE_META_KEY = "hermes/locale";
const WIDGET_CONTENT_LOCALE_META_KEY = "hermes/content_locale";
const METHOD_TOOL_RESULT = "ui/notifications/tool-result";
const WIDGET_AGENT_STATUS = "agent-status";
const WIDGET_MY_NUMBER = "my-number";
const WIDGET_CALLS = "calls";
const WIDGET_CALL = "call";
const SKRIPT_VOR_DER_BRUECKE = -2;
const WIDGETS = await ausgelieferteWidgets();
const anrufliste = await import("../../src/ui/widgets/calls/anrufliste.ts").catch(() => ({}));
const WIDGET_SCHLUESSEL = schluesselbestandAus(WIDGETS.call);
const widgetHtml = (id) => WIDGETS[id];
const NICHT_SICHTBAR = new Set(["script", "style", "svg", "head"]);
const ANZEIGE_ATTRIBUT = /^data-(?:[a-z_]+-display|status-label|hud-phase)$/;

function besuche(knoten, besucher, weg = []) {
  for (const kind of knoten.children ?? []) {
    besucher(kind, weg, knoten);
    if (kind.kind === "element") besuche(kind, besucher, [...weg, kind.name]);
  }
}

function attributeAllerElemente(html) {
  const attribute = [];
  besuche(parsers.html.parse(html, {}), (knoten) => {
    if (knoten.kind === "element") attribute.push(...knoten.attrs);
  });
  return attribute;
}

function sichtbareTexte(html) {
  const texte = [];
  besuche(parsers.html.parse(html, {}), (knoten, weg, eltern) => {
    if (knoten.kind !== "text" || weg.some((name) => NICHT_SICHTBAR.has(name))) return;
    if (eltern.attrs?.some((attribut) => attribut.name === "data-i18n")) return;
    const text = knoten.value.trim();
    if (text.length > 0) texte.push(text);
  });
  return texte;
}
const skriptMit = (html, teil) => skriptbloecke(html).find((code) => code.includes(teil));
const I18N_SKRIPT = skriptMit(widgetHtml("call"), "HermesI18n = {");

const ALL_WIDGET_IDS = [WIDGET_AGENT_STATUS, WIDGET_MY_NUMBER, WIDGET_CALLS, WIDGET_CALL];
const UI_INITIALIZE_ID = 1;
const METHOD_HOST_CONTEXT_CHANGED = "ui/notifications/host-context-changed";

function fakeLabel(key) {
  const attrs = { "data-i18n": key };
  return {
    textContent: key,
    getAttribute: (name) => attrs[name] ?? null,
    setAttribute: (name, value) => {
      attrs[name] = value;
    },
  };
}

function startI18n(labelKeys = ["Duration", "Call ended"]) {
  const labels = labelKeys.map(fakeLabel);
  const listeners = {};
  const documentElement = { lang: "" };
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.document = {
    documentElement,
    readyState: "complete",
    querySelectorAll: () => labels,
    addEventListener() {},
  };
  sandbox.addEventListener = (type, handler) => {
    listeners[type] = handler;
  };
  vm.createContext(sandbox);
  vm.runInContext(I18N_SKRIPT, sandbox);
  const send = (data) => listeners.message({ data });
  return {
    labels,
    documentElement,
    locale: () => sandbox.window.HermesI18n.locale,
    toolResult: (meta) => send({ method: METHOD_TOOL_RESULT, params: { _meta: meta } }),
    hostInit: (hostContext) => send({ jsonrpc: "2.0", id: UI_INITIALIZE_ID, result: { hostContext } }),
    hostChanged: (params) => send({ jsonrpc: "2.0", method: METHOD_HOST_CONTEXT_CHANGED, params }),
    texts: () => labels.map((el) => el.textContent),
  };
}

const tenant = (lang) => anrufMeta(lang);
const content = (lang) => ({ [WIDGET_CONTENT_LOCALE_META_KEY]: lang });

const DE = BESCHRIFTUNGEN.de;
const FR = BESCHRIFTUNGEN.fr;

test("WSP-1 (Sprachwahl, Tabelle) - nur die Anrufsprache aus hermes/locale entscheidet die Widget-Sprache, eine Inhaltssprache aendert nichts", () => {
  const faelle = [
    { name: "de", meta: [tenant("de")], lang: "de", texte: [DE.Duration, DE["Call ended"]] },
    { name: "fr", meta: [tenant("fr")], lang: "fr", texte: [FR.Duration, FR["Call ended"]] },
    { name: "de, Inhalt unbekannt", meta: [{ ...tenant("de"), ...content(null) }], lang: "de", texte: [DE.Duration, DE["Call ended"]] },
    { name: "de, Inhalt fr", meta: [{ ...tenant("de"), ...content("fr") }], lang: "de", texte: [DE.Duration, DE["Call ended"]] },
    { name: "fr, Inhalt en", meta: [{ ...tenant("fr"), ...content("en") }], lang: "fr", texte: [FR.Duration, FR["Call ended"]] },
    { name: "de, danach unbekannter Inhalt", meta: [tenant("de"), content(null)], lang: "de", texte: [DE.Duration, DE["Call ended"]] },
    { name: "voller Sprachcode de-DE", meta: [tenant("de-DE")], lang: "de-DE", texte: [DE.Duration, DE["Call ended"]] },
    { name: "voller Sprachcode fr-CA", meta: [tenant("fr-CA")], lang: "fr-CA", texte: [FR.Duration, FR["Call ended"]] },
    { name: "en", meta: [tenant("en")], lang: "en", texte: ["Duration", "Call ended"] },
    { name: "Sprache kein String", meta: [{ [WIDGET_LOCALE_META_KEY]: { x: 1 } }], lang: "en", texte: ["Duration", "Call ended"] },
  ];
  for (const fall of faelle) {
    const widget = startI18n();
    for (const meta of fall.meta) widget.toolResult(meta);
    assert.deepEqual(widget.texts(), fall.texte, `${fall.name}: Beschriftungen in der Anrufsprache`);
    assert.equal(widget.documentElement.lang, fall.lang, `${fall.name}: lang ist der volle Sprachcode des Anrufs`);
  }
});

test("WSP-2 (Host ohne Wirkung, Tabelle) - hostContext.locale aendert die Widget-Sprache nie, weder beim Start noch bei einer Aenderung", () => {
  const faelle = [
    { name: "nur Host de-DE", schritte: (w) => w.hostInit({ locale: "de-DE" }), texte: ["Duration", "Call ended"] },
    { name: "nur Host-Aenderung fr", schritte: (w) => w.hostChanged({ locale: "fr" }), texte: ["Duration", "Call ended"] },
    {
      name: "Anruf fr, Host de-DE beim Start",
      schritte: (w) => {
        w.hostInit({ locale: "de-DE" });
        w.toolResult(tenant("fr"));
      },
      texte: [FR.Duration, FR["Call ended"]],
    },
    {
      name: "Anruf fr, Host meldet danach de-DE",
      schritte: (w) => {
        w.toolResult(tenant("fr"));
        w.hostInit({ locale: "de-DE" });
      },
      texte: [FR.Duration, FR["Call ended"]],
    },
    {
      name: "Anruf fr, Host wechselt waehrend der Anzeige auf en-US",
      schritte: (w) => {
        w.hostInit({ locale: "de-DE" });
        w.toolResult(tenant("fr"));
        w.hostChanged({ locale: "en-US" });
      },
      texte: [FR.Duration, FR["Call ended"]],
    },
    {
      name: "Anruf de, Host fr",
      schritte: (w) => {
        w.toolResult(tenant("de"));
        w.hostChanged({ locale: "fr" });
      },
      texte: [DE.Duration, DE["Call ended"]],
    },
  ];
  for (const fall of faelle) {
    const widget = startI18n();
    fall.schritte(widget);
    assert.deepEqual(widget.texts(), fall.texte, fall.name);
  }
});

test("WSP-3 (Umschalten) - schon geschriebene Texte folgen einer spaeteren Anrufsprache, ein unbekannter Inhalt schaltet nicht auf Englisch", () => {
  const widget = startI18n(["Duration", "Call ended"]);
  widget.toolResult(tenant("de"));
  assert.deepEqual(widget.texts(), [DE.Duration, DE["Call ended"]]);

  widget.toolResult(content(null));
  assert.deepEqual(widget.texts(), [DE.Duration, DE["Call ended"]], "unbekannter Inhalt -> Beschriftungen bleiben in der Anrufsprache");

  widget.toolResult(tenant("fr"));
  assert.deepEqual(widget.texts(), [FR.Duration, FR["Call ended"]], "eine neue Anrufsprache schreibt alle Beschriftungen um, kein Gemisch");
});

function schluesselAusMarkup(html) {
  return attributeAllerElemente(html).filter(({ name }) => name === "data-i18n").map(({ value }) => value);
}

const TEXT = String.raw`"((?:[^"\\]|\\.)+)"`;
const SCHLUESSEL_MUSTER = [
  new RegExp(String.raw`\bt\(${TEXT}\)`, "g"),
  new RegExp(String.raw`(?:pillLabel|hudPhase):\s*${TEXT}`, "g"),
];

function schluesselAusSkript(html) {
  const code = skriptbloecke(html).join("\n");
  return SCHLUESSEL_MUSTER.flatMap((muster) => [...code.matchAll(muster)].map(([, text]) => JSON.parse(`"${text}"`)));
}

const HOECHSTES_ZAHLWORT = 12;
const ZAHLWORT_SCHLUESSEL = Array.from({ length: HOECHSTES_ZAHLWORT }, (_, index) => `number ${String(index + 1)}`);
const SCHLUESSEL_DER_ANRUFLISTE = [
  "Hermes has handled",
  "no calls",
  "yet.",
  "Hermes handled",
  "{n} call",
  "{n} calls",
  "recently.",
  "Unknown number",
  ...ZAHLWORT_SCHLUESSEL,
];

function listenElement(startattribute = {}, text = "") {
  const attribute = { ...startattribute };
  const kinder = [];
  return {
    textContent: text,
    style: {},
    className: "",
    classList: { add() {} },
    get children() {
      return kinder;
    },
    get firstChild() {
      return kinder[0] ?? null;
    },
    getAttribute: (name) => attribute[name] ?? null,
    setAttribute: (name, wert) => {
      attribute[name] = wert;
    },
    appendChild: (kind) => kinder.push(kind),
    insertBefore: (kind) => kinder.unshift(kind),
    querySelector: (auswahl) => kinder.find((kind) => auswahl === `[data-field="${String(kind.getAttribute("data-field"))}"]`) ?? null,
  };
}

function zeileOhneNamen() {
  const zeile = listenElement();
  zeile.appendChild(listenElement({ "data-field": "direction", "data-i18n": "Inbound" }, "Inbound"));
  zeile.appendChild(listenElement({ "data-field": "counterparty" }, ""));
  zeile.appendChild(listenElement({ "data-field": "status", "data-i18n": "Completed" }, "Completed"));
  zeile.appendChild(listenElement({ "data-field": "startedAt" }, "2026-12-10T13:30:00.000Z"));
  return zeile;
}

function schluesselDerAnrufliste() {
  assert.equal(typeof anrufliste.anruflisteStarten, "function", "src/ui/widgets/calls/anrufliste.ts stellt anruflisteStarten(fenster) bereit");
  const gefragt = new Set();
  const hoerer = [];
  const beobachter = new Map();
  const liste = listenElement();
  const knoten = { '[data-mcp="calls"]': liste, '[data-kopf="vor"]': listenElement(), '[data-kopf="zahl"]': listenElement(), '[data-kopf="nach"]': listenElement() };
  const dokument = { documentElement: { lang: "en" }, querySelector: (auswahl) => knoten[auswahl] ?? null, createElement: () => listenElement() };
  anrufliste.anruflisteStarten({
    document: dokument,
    MutationObserver: class {
      constructor(rueckruf) {
        this.rueckruf = rueckruf;
      }
      observe(ziel) {
        beobachter.set(ziel, this.rueckruf);
      }
    },
    addEventListener: (art, fn) => art === "message" && hoerer.push(fn),
    HermesI18n: {
      uebersetze: (schluessel) => {
        gefragt.add(schluessel);
        return schluessel;
      },
    },
  });
  liste.appendChild(zeileOhneNamen());
  beobachter.get(liste)?.();
  for (let anzahl = 0; anzahl <= HOECHSTES_ZAHLWORT; anzahl += 1) {
    const calls = Array.from({ length: anzahl }, () => ({}));
    for (const fn of hoerer) fn({ data: { method: METHOD_TOOL_RESULT, params: { structuredContent: { calls } } } });
  }
  return [...gefragt];
}

function schluesselDesSkripts(id, html) {
  if (id !== WIDGET_CALLS) return schluesselAusSkript(html);
  const gefragt = schluesselDerAnrufliste();
  assert.deepEqual(
    SCHLUESSEL_DER_ANRUFLISTE.filter((schluessel) => !gefragt.includes(schluessel)),
    [],
    "anruflisteStarten fragt HermesI18n.uebersetze nach jedem Schluessel der Ueberschrift, der Zahlwoerter und der unbekannten Nummer",
  );
  return gefragt;
}

test("WSP-4 (Vollstaendigkeit) - jeder im Widget verwendete Beschriftungsschluessel steht im englischen Schluesselbestand, aus dem jede Sprache erzeugt wird", () => {
  for (const id of ALL_WIDGET_IDS) {
    const html = widgetHtml(id);
    const schluessel = new Set([...schluesselAusMarkup(html), ...schluesselDesSkripts(id, html)]);
    assert.ok(schluessel.size > 0, `${id}: Schluessel gefunden`);
    const fehlend = [...schluessel].filter((key) => !WIDGET_SCHLUESSEL.includes(key));
    assert.deepEqual(fehlend, [], `${id}: Schluessel ausserhalb des Schluesselbestands`);
  }
});

test("WSP-6 (Text im Markup) - ausserhalb von data-i18n steht in keinem Widget ein sprachgebundener Text", () => {
  const neutral = /^(?:[—·\s\d:.,%/()+-]*|Hermes)$/;
  for (const id of ALL_WIDGET_IDS) {
    const sprachgebunden = sichtbareTexte(widgetHtml(id)).filter((text) => !neutral.test(text));
    assert.deepEqual(sprachgebunden, [], `${id}: Text ohne data-i18n im Markup`);
  }
});

function anrufListeImBrowser() {
  const alle = [];
  const neuesElement = () => {
    const element = schlichtesElement();
    alle.push(element);
    return element;
  };
  const container = neuesElement();
  container.setAttribute("data-mcp-row", "direction,counterparty,status,startedAt,summary");
  const listeners = [];
  const sandbox = { parent: { postMessage() {} } };
  sandbox.window = sandbox;
  sandbox.document = {
    documentElement: { lang: "" },
    readyState: "complete",
    body: schlichtesElement(),
    defaultView: sandbox,
    querySelector: () => null,
    querySelectorAll: (selektor) => {
      if (selektor === "[data-i18n]") return alle.filter((element) => element.getAttribute("data-i18n") !== null);
      return selektor === '[data-mcp="calls"]' ? [container] : [];
    },
    createElement: neuesElement,
    addEventListener() {},
  };
  sandbox.addEventListener = (type, handler) => {
    if (type === "message") listeners.push(handler);
  };
  vm.createContext(sandbox);
  vm.runInContext(I18N_SKRIPT, sandbox);
  vm.runInContext(skriptMit(widgetHtml(WIDGET_CALLS), "function renderRows"), sandbox);
  return {
    emit: (params) => listeners.forEach((handler) => handler({ data: { method: METHOD_TOOL_RESULT, params }, source: sandbox.parent })),
    nachricht: (data) => listeners.forEach((handler) => handler({ data, source: sandbox.parent })),
    zeilen: () => container.children.map((zeile) => zellenwerte(zeile, (zelle) => zelle.textContent)),
  };
}

function zellenwerte(zeile, lese) {
  return Object.fromEntries(zeile.children.map((zelle) => [zelle.getAttribute("data-field"), lese(zelle)]));
}

const EINTRAEGE = [
  { direction: "outbound", counterparty: "+4930", status: "completed", startedAt: "30.10.", summary: "Termin" },
  { direction: "inbound", counterparty: "+4931", status: "in_progress", startedAt: "30.10." },
  { direction: "outbound", counterparty: "+4932", status: "dialing", startedAt: "30.10." },
  { direction: "outbound", counterparty: "+4933", status: "failed", startedAt: "30.10." },
  { direction: "outbound", counterparty: "+4934", status: "cancelled", startedAt: "30.10." },
  { direction: "outbound", counterparty: "+4935", status: "neuer_status", startedAt: "30.10." },
];
const LISTE_ERWARTET = {
  en: {
    richtung: ["Outbound", "Inbound", "Outbound", "Outbound", "Outbound", "Outbound"],
    status: ["Completed", "In call", "Placing call", "Failed", "Cancelled", "Result unknown"],
  },
  de: {
    richtung: ["Ausgehend", "Eingehend", "Ausgehend", "Ausgehend", "Ausgehend", "Ausgehend"],
    status: ["Abgeschlossen", "Im Gespräch", "Anruf wird platziert", "Fehlgeschlagen", "Abgebrochen", "Ergebnis unbekannt"],
  },
  fr: {
    richtung: ["Sortant", "Entrant", "Sortant", "Sortant", "Sortant", "Sortant"],
    status: ["Terminé", "En communication", "Numérotation en cours", "Échec", "Annulé", "Résultat inconnu"],
  },
};

test("WSP-7 (Anrufliste) - Richtung und Status erscheinen als Beschriftung der Widget-Sprache, nie als Roh-Token", () => {
  for (const [sprache, erwartet] of Object.entries(LISTE_ERWARTET)) {
    const liste = anrufListeImBrowser();
    liste.emit({ _meta: tenant(sprache), structuredContent: { calls: EINTRAEGE } });
    const zeilen = liste.zeilen();
    assert.deepEqual(zeilen.map((zeile) => zeile.direction), erwartet.richtung, `${sprache}: Richtung`);
    assert.deepEqual(zeilen.map((zeile) => zeile.status), erwartet.status, `${sprache}: Status`);
    assert.equal(zeilen[0].counterparty, "+4930", `${sprache}: Rufnummer bleibt unveraendert`);
    assert.equal(zeilen[0].summary, "Termin", `${sprache}: Inhalt bleibt unveraendert`);
  }
});

test("WSP-8 (Anrufliste) - schon gezeichnete Zeilen folgen einer neuen Anrufsprache, ein unbekannter Inhalt laesst sie in der Anrufsprache", () => {
  const liste = anrufListeImBrowser();
  liste.emit({ _meta: tenant("de"), structuredContent: { calls: EINTRAEGE } });
  assert.equal(liste.zeilen()[0].status, "Abgeschlossen");
  liste.emit({ _meta: content(null) });
  assert.deepEqual(liste.zeilen().map((zeile) => zeile.status), LISTE_ERWARTET.de.status, "unbekannter Inhalt -> weiter deutsch");
  liste.emit({ _meta: tenant("fr") });
  const zeilen = liste.zeilen();
  assert.deepEqual(zeilen.map((zeile) => zeile.direction), LISTE_ERWARTET.fr.richtung);
  assert.deepEqual(zeilen.map((zeile) => zeile.status), LISTE_ERWARTET.fr.status);
});

test("WSP-19 (Anrufliste) - die Liste eines fr-Anrufs bleibt franzoesisch, auch wenn der Host de-DE meldet oder auf en-US wechselt", () => {
  const liste = anrufListeImBrowser();
  liste.nachricht({ jsonrpc: "2.0", id: UI_INITIALIZE_ID, result: { hostContext: { locale: "de-DE" } } });
  liste.emit({ _meta: tenant("fr"), structuredContent: { calls: EINTRAEGE } });
  liste.nachricht({ jsonrpc: "2.0", method: METHOD_HOST_CONTEXT_CHANGED, params: { locale: "en-US" } });
  const zeilen = liste.zeilen();
  assert.deepEqual(zeilen.map((zeile) => zeile.direction), LISTE_ERWARTET.fr.richtung, "Richtung franzoesisch");
  assert.deepEqual(zeilen.map((zeile) => zeile.status), LISTE_ERWARTET.fr.status, "Status franzoesisch");
});

function schlichtesElement() {
  const attrs = {};
  return {
    _text: "",
    className: "",
    style: {},
    children: [],
    firstChild: null,
    get textContent() {
      return this._text;
    },
    set textContent(value) {
      this._text = value;
    },
    getAttribute: (name) => attrs[name] ?? null,
    setAttribute: (name, value) => {
      attrs[name] = String(value);
    },
    removeAttribute: (name) => {
      delete attrs[name];
    },
    appendChild(child) {
      this.children.push(child);
    },
    removeChild() {},
    addEventListener() {},
  };
}

function callWidgetImBrowser() {
  const elemente = new Map();
  const element = (selektor) => {
    if (!elemente.has(selektor)) elemente.set(selektor, schlichtesElement());
    return elemente.get(selektor);
  };
  const listeners = [];
  const gesendet = [];
  const sandbox = { __hermesUiReady: true, parent: { postMessage: (nachricht) => gesendet.push(nachricht) }, setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {} };
  sandbox.window = sandbox;
  sandbox.document = {
    documentElement: { lang: "" },
    readyState: "complete",
    body: schlichtesElement(),
    querySelector: element,
    querySelectorAll: () => [...elemente.values()].filter((el) => el.getAttribute("data-i18n") !== null),
    createElement: schlichtesElement,
    addEventListener() {},
  };
  sandbox.addEventListener = (type, handler) => {
    if (type === "message") listeners.push(handler);
  };
  sandbox.CustomEvent = function CustomEvent(type) {
    this.type = type;
  };
  sandbox.dispatchEvent = () => {};
  vm.createContext(sandbox);
  const html = widgetHtml(WIDGET_CALL);
  const eigenes = skriptbloecke(html).at(SKRIPT_VOR_DER_BRUECKE);
  vm.runInContext(I18N_SKRIPT, sandbox);
  vm.runInContext(eigenes, sandbox);
  element('[data-mcp="call_id"]').textContent = "call_1";
  return {
    element,
    gesendet,
    emit: (data) => listeners.forEach((handler) => handler({ data })),
  };
}

const PUSH_STATUS = { call_id: "call_1", status: "completed", duration_s: 5, last_transcript_lines: [], failure_reason: null };
const PUSH_ERGEBNIS = { call_id: "call_1", result_summary: "Summary", objective_achieved: true, outcome: null, next_step: null };

function anzeige(widget) {
  return {
    pille: widget.element("[data-status-label]").textContent,
    phase: widget.element("[data-hud-phase]").textContent,
    ziel: widget.element("[data-objective-display]").textContent,
  };
}

test("WSP-9 (Call-Widget) - Status, HUD-Phase und Ziel-erreicht stehen komplett in der Anrufsprache; ein unbekannter Ergebnis-Text schaltet nicht auf Englisch", () => {
  const widget = callWidgetImBrowser();
  widget.emit({ method: METHOD_TOOL_RESULT, params: { _meta: tenant("de"), structuredContent: PUSH_STATUS } });
  widget.emit({ method: METHOD_TOOL_RESULT, params: { structuredContent: PUSH_ERGEBNIS } });
  assert.deepEqual(anzeige(widget), { pille: "Abgeschlossen", phase: "Der Anruf ist erledigt.", ziel: "" }, "alles Deutsch");

  widget.emit({ method: METHOD_TOOL_RESULT, params: { _meta: content(null), structuredContent: PUSH_ERGEBNIS } });
  assert.deepEqual(anzeige(widget), { pille: "Abgeschlossen", phase: "Der Anruf ist erledigt.", ziel: "" }, "unbekannter Inhalt -> weiter alles Deutsch");
});

test("WSP-10 (Call-Widget) - die Antwort auf den eigenen get_call_result-Aufruf laesst die Karte in der Anrufsprache, auch bei Zusammenfassung ohne Ergebnis", () => {
  for (const meta of [content("fr"), content(null), { ...tenant("de"), ...content(null) }, {}]) {
    const widget = callWidgetImBrowser();
    widget.emit({ method: METHOD_TOOL_RESULT, params: { _meta: tenant("de"), structuredContent: PUSH_STATUS } });
    const anfrage = widget.gesendet.find((nachricht) => nachricht.params?.name === "get_call_result");
    assert.ok(anfrage, "completed loest get_call_result aus");
    widget.emit({ jsonrpc: "2.0", id: anfrage.id, result: { _meta: meta, structuredContent: { ...PUSH_ERGEBNIS, objective_achieved: null } } });
    assert.deepEqual(anzeige(widget), { pille: "Abgeschlossen", phase: "Der Anruf ist erledigt.", ziel: "" }, JSON.stringify(meta));
  }
});

test("WSP-20 (Call-Widget) - die Karte eines fr-Anrufs bleibt franzoesisch, auch wenn der Host de-DE meldet oder auf en-US wechselt", () => {
  const widget = callWidgetImBrowser();
  widget.emit({ jsonrpc: "2.0", id: UI_INITIALIZE_ID, result: { hostContext: { locale: "de-DE" } } });
  widget.emit({ method: METHOD_TOOL_RESULT, params: { _meta: tenant("fr"), structuredContent: PUSH_STATUS } });
  widget.emit({ jsonrpc: "2.0", method: METHOD_HOST_CONTEXT_CHANGED, params: { locale: "en-US" } });
  assert.equal(anzeige(widget).pille, FR.Completed, "Status-Pille franzoesisch");
  assert.equal(anzeige(widget).phase, FR["The call is done."], "HUD-Phase franzoesisch");
});

test("WSP-18 (Call-Widget) - ein Anzeigefeld, das erst mit Beschriftung und dann ohne geschrieben wird, behaelt beim Sprachwechsel die neue Anzeige", () => {
  const widget = callWidgetImBrowser();
  const sende = (params) => widget.emit({ method: METHOD_TOOL_RESULT, params });
  const ziel = () => widget.element("[data-objective-display]").textContent;
  const grund = () => widget.element("[data-failure-display]").textContent;

  sende({ _meta: { ...tenant("de"), ...content("de") }, structuredContent: { ...PUSH_STATUS, status: "failed", failure_reason: "busy" } });
  sende({ structuredContent: PUSH_ERGEBNIS });
  assert.deepEqual([grund(), ziel()], ["Besetzt", ""], "erst mit Beschriftung");

  sende({ structuredContent: { ...PUSH_STATUS, status: "failed", failure_reason: null } });
  sende({ structuredContent: { ...PUSH_ERGEBNIS, objective_achieved: "vielleicht" } });
  assert.deepEqual([grund(), ziel()], ["\u2014", ""], "dann ohne Beschriftung");

  sende({ _meta: { ...tenant("fr"), ...content("fr") } });
  assert.deepEqual([grund(), ziel()], ["\u2014", ""], "der Sprachwechsel setzt die alte Beschriftung nicht wieder ein");
});

const INHALT_AUSGENOMMEN = Object.freeze({
  last_transcript_lines: "Transkript: bleibt in der Originalsprache des Gespraechs",
});
const KENNUNG_OHNE_SPRACHE = Object.freeze({
  call_id: "Kennung",
  status: "roher Statuswert, unsichtbar (slot-hidden), angezeigt wird die Beschriftung",
  "data-duration-display": "Zeit als m:ss",
  "data-number-display": "Rufnummer, sprachunabhaengig",
});
const IN_NUTZERSPRACHE = Object.freeze({
  result_summary: "Ergebnis-Text in der Anrufsprache",
  next_step: "Ergebnis-Karte in der Anrufsprache",
  "data-failure-display": "Beschriftung mit Schluessel",
  "data-state-display": "Beschriftung mit Schluessel",
  "data-assignment-display": "Auftragssatz in der Anrufsprache",
  "data-hud-phase": "Beschriftung mit Schluessel",
});

function angezeigteFelder(html) {
  const felder = attributeAllerElemente(html).flatMap(({ name, value }) => {
    if (name === "data-mcp") return [value];
    return ANZEIGE_ATTRIBUT.test(name) ? [name] : [];
  });
  return [...new Set(felder)];
}

test("WSP-11 (Ausnahmen benannt) - jedes angezeigte Feld des Call-Widgets ist entweder in der Nutzersprache, eine Kennung oder ein ausdruecklich ausgenommener Inhalt", () => {
  const felder = angezeigteFelder(widgetHtml(WIDGET_CALL));
  const eingeordnet = new Set([...Object.keys(INHALT_AUSGENOMMEN), ...Object.keys(KENNUNG_OHNE_SPRACHE), ...Object.keys(IN_NUTZERSPRACHE)]);
  assert.deepEqual(felder.filter((feld) => !eingeordnet.has(feld)), [], "neues Feld ohne Zuordnung zur Sprachregel");
  assert.deepEqual([...eingeordnet].filter((feld) => !felder.includes(feld)), [], "Zuordnung ohne Feld im Widget");
});

function i18nMitSchluessel(html, schluessel) {
  const beschriftung = fakeLabel(schluessel);
  const seite = uebersetzungDerSeite(html, { beschriftungen: [beschriftung] });
  return { beschriftung, toolResult: (meta) => seite.werkzeugergebnis(meta) };
}

test("WSP-21 (Ergebnisbestand) - in jedem Widget gilt jeder Text aus ERGEBNIS_SCHLUESSEL als bekannter Schluessel, seine Beschriftung aus hermes/labels wird angezeigt", () => {
  for (const id of ALL_WIDGET_IDS) {
    const html = widgetHtml(id);
    const ergebnisSchluessel = ergebnisbestandAus(html);
    assert.ok(ergebnisSchluessel.length > 0, `${id}: das Widget kennt die Ergebnissaetze aus ERGEBNIS_SCHLUESSEL`);
    for (const [nummer, schluessel] of ergebnisSchluessel.entries()) {
      const widget = i18nMitSchluessel(html, schluessel);
      const text = `etiqueta ${String(nummer)}`;
      widget.toolResult({ [WIDGET_LOCALE_META_KEY]: "es", "hermes/labels": { [schluessel]: text } });
      assert.equal(widget.beschriftung.textContent, text, `${id}: "${schluessel}" wird aus hermes/labels angezeigt`);
    }
  }
});
