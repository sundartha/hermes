import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { parsers } from "prettier/plugins/html";

import { ergebnisbestandAus, zeilenIm } from "../helpers/anrufkarte-ergebniszeile.js";
import { schluesselbestandAus } from "../helpers/widget-schluesselbestand.js";
import { uebersetzungsskripte } from "../helpers/widget-uebersetzung.js";
import { ausgelieferteWidgets, kartenSkript, skriptbloecke } from "./hilfe-7235-widgets.js";

const WIDGETS = await ausgelieferteWidgets();
const WIDGET_SCHLUESSEL = schluesselbestandAus(WIDGETS.call);
const ERGEBNIS_SCHLUESSEL = ergebnisbestandAus(WIDGETS.call);
const ALLE_SCHLUESSEL = [...WIDGET_SCHLUESSEL, ...ERGEBNIS_SCHLUESSEL];
const ERGEBNIS = "ui/notifications/tool-result";
const HOST_KONTEXT_GEAENDERT = "ui/notifications/host-context-changed";
const UI_INITIALIZE_ID = 1;
const SPRACHE = "hermes/locale";
const BESCHRIFTUNGEN = "hermes/labels";
const PLATZHALTER = /\{[^}]+\}/g;
const KURZESTES_ENGLISCHES_STUECK = 3;
const OHNE_DOM = new Set(["script", "style", "head", "template"]);
const OHNE_TEXT = new Set(["svg"]);

const WORT_JE_SPRACHE = Object.freeze({ es: "etiqueta", pt: "rótulo", el: "ετικέτα", ja: "ラベル" });
const TESTSPRACHEN = Object.keys(WORT_JE_SPRACHE);

function beschriftungenFuer(sprache) {
  const wort = WORT_JE_SPRACHE[sprache];
  return Object.fromEntries(
    ALLE_SCHLUESSEL.map((schluessel, nummer) => {
      const platzhalter = schluessel.match(PLATZHALTER) ?? [];
      return [schluessel, [`${wort}${String(nummer)}`, ...platzhalter].join(" ")];
    }),
  );
}

const anrufMeta = (sprache) => ({ [SPRACHE]: sprache, [BESCHRIFTUNGEN]: beschriftungenFuer(sprache) });

const ENGLISCHE_STUECKE = [
  ...new Set(
    ALLE_SCHLUESSEL.flatMap((schluessel) => schluessel.split(PLATZHALTER))
      .map((stueck) => stueck.trim())
      .filter((stueck) => stueck.length >= KURZESTES_ENGLISCHES_STUECK && /[A-Za-z]/.test(stueck)),
  ),
];

class Knoten {
  constructor(tag, attribute = {}) {
    this.tagName = tag;
    this.attribute = new Map(Object.entries(attribute));
    this.kinder = [];
    this.eigenerText = "";
    this.style = {
      setProperty: (name, wert) => {
        this.style[name] = wert;
      },
    };
    this.className = attribute.class ?? "";
    this.beimKlick = [];
    this.classList = {
      add: (name) => this.klassen(name, true),
      remove: (name) => this.klassen(name, false),
      toggle: (name, an) => this.klassen(name, an ?? !this.className.split(" ").includes(name)),
      contains: (name) => this.className.split(" ").includes(name),
    };
  }

  klassen(name, an) {
    const liste = this.className.split(" ").filter((klasse) => klasse && klasse !== name);
    this.className = (an ? [...liste, name] : liste).join(" ");
  }

  get textContent() {
    return this.eigenerText + this.kinder.map((kind) => kind.textContent).join("");
  }

  set textContent(wert) {
    this.eigenerText = String(wert);
    this.kinder = [];
  }

  get children() {
    return this.kinder;
  }

  get firstChild() {
    return this.kinder[0] ?? null;
  }

  setAttribute(name, wert) {
    this.attribute.set(name, String(wert));
  }

  getAttribute(name) {
    return this.attribute.has(name) ? this.attribute.get(name) : null;
  }

  hasAttribute(name) {
    return this.attribute.has(name);
  }

  removeAttribute(name) {
    this.attribute.delete(name);
  }

  appendChild(kind) {
    this.kinder.push(kind);
    return kind;
  }

  insertBefore(kind, vor) {
    const stelle = this.kinder.indexOf(vor);
    this.kinder.splice(stelle < 0 ? this.kinder.length : stelle, 0, kind);
    return kind;
  }

  removeChild(kind) {
    this.kinder.splice(this.kinder.indexOf(kind), 1);
    return kind;
  }

  addEventListener(art, fn) {
    if (art === "click") this.beimKlick.push(fn);
  }

  click() {
    for (const fn of this.beimKlick) fn();
  }

  nachfahren() {
    return this.kinder.flatMap((kind) => [kind, ...kind.nachfahren()]);
  }

  passt(teil) {
    const attribut = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(teil);
    if (attribut) return this.attribute.has(attribut[1]) && (attribut[2] === undefined || this.attribute.get(attribut[1]) === attribut[2]);
    if (teil.startsWith(".")) return this.className.split(" ").includes(teil.slice(1));
    return this.tagName === teil;
  }

  querySelectorAll(selektor) {
    const teile = selektor.trim().split(/\s+/);
    let treffer = [this];
    for (const teil of teile) treffer = treffer.flatMap((knoten) => knoten.nachfahren().filter((kind) => kind.passt(teil)));
    return [...new Set(treffer)];
  }

  querySelector(selektor) {
    return this.querySelectorAll(selektor)[0] ?? null;
  }
}

function baueKnoten(quelle, ohneText = false) {
  const attribute = Object.fromEntries((quelle.attrs ?? []).map(({ name, value }) => [name, value ?? ""]));
  const knoten = new Knoten(quelle.name, attribute);
  knoten.ohneText = ohneText || OHNE_TEXT.has(quelle.name);
  for (const kind of quelle.children ?? []) {
    if (kind.kind === "text") knoten.eigenerText += kind.value;
    else if (kind.kind === "element" && !OHNE_DOM.has(kind.name)) knoten.appendChild(baueKnoten(kind, knoten.ohneText));
  }
  return knoten;
}

function koerperAus(html) {
  const suche = (knoten) => {
    if (knoten.kind === "element" && knoten.name === "body") return knoten;
    for (const kind of knoten.children ?? []) {
      const fund = suche(kind);
      if (fund) return fund;
    }
    return null;
  };
  return baueKnoten(suche(parsers.html.parse(html, {})));
}

function seiteFuer(html) {
  const koerper = koerperAus(html);
  const wurzel = new Knoten("html");
  wurzel.appendChild(koerper);
  const hoerer = [];
  const beobachter = [];
  const gesendet = [];
  const nichts = () => 1;
  const fenster = { __hermesUiReady: true, parent: { postMessage: (nachricht) => gesendet.push(nachricht) } };
  Object.assign(fenster, { window: fenster, setInterval: nichts, clearInterval: nichts, setTimeout: nichts, clearTimeout: nichts });
  fenster.requestAnimationFrame = nichts;
  fenster.matchMedia = (abfrage) => ({ matches: abfrage.includes("prefers-reduced-motion") });
  fenster.addEventListener = (art, fn) => art === "message" && hoerer.push(fn);
  fenster.dispatchEvent = nichts;
  fenster.CustomEvent = class {};
  fenster.MutationObserver = class {
    constructor(rueckruf) {
      beobachter.push(rueckruf);
    }
    observe() {}
  };
  fenster.document = {
    documentElement: wurzel,
    readyState: "complete",
    body: koerper,
    defaultView: fenster,
    querySelector: (selektor) => wurzel.querySelector(selektor),
    querySelectorAll: (selektor) => wurzel.querySelectorAll(selektor),
    createElement: (tag) => new Knoten(tag),
    addEventListener: nichts,
  };
  wurzel.lang = "";
  vm.createContext(fenster);
  const melde = (daten) => {
    for (const fn of hoerer) fn({ data: daten, source: fenster.parent });
    for (const rueckruf of beobachter) rueckruf([]);
  };
  return { fenster, wurzel, koerper, gesendet, melde };
}

function sichtbareTexte(seite) {
  const texte = [];
  for (const knoten of [seite.koerper, ...seite.koerper.nachfahren()]) {
    if (knoten.ohneText || knoten.className.split(" ").includes("slot-hidden")) continue;
    if (knoten.eigenerText.trim()) texte.push(knoten.eigenerText.trim());
    const bezeichnung = knoten.getAttribute("aria-label");
    if (bezeichnung) texte.push(bezeichnung);
  }
  return texte;
}

function englischeReste(seite) {
  return sichtbareTexte(seite).flatMap((text) => ENGLISCHE_STUECKE.filter((stueck) => text.includes(stueck)).map((stueck) => `"${stueck}" in "${text}"`));
}

const skriptMit = (html, teil) => skriptbloecke(html).find((code) => code.includes(teil));

function anrufkarte() {
  const html = WIDGETS.call;
  const seite = seiteFuer(html);
  vm.runInContext(kartenSkript(html), seite.fenster);
  seite.wurzel.querySelector('[data-mcp="call_id"]').textContent = "anruf_1";
  return seite;
}

function anrufliste() {
  const html = WIDGETS.calls;
  const seite = seiteFuer(html);
  const [buendelDerKarte] = skriptbloecke(html);
  vm.runInContext(buendelDerKarte, seite.fenster);
  vm.runInContext(skriptMit(html, "function renderRows"), seite.fenster);
  return seite;
}

function statuskarte() {
  const html = WIDGETS["agent-status"];
  const seite = seiteFuer(html);
  const [kartenskript] = uebersetzungsskripte(html);
  assert.ok(kartenskript, "die ausgelieferte Statuskarte bringt das Kartenskript mit, das HermesI18n setzt");
  vm.runInContext(kartenskript, seite.fenster);
  return seite;
}

const ergebnis = (seite, meta, structuredContent) => seite.melde({ method: ERGEBNIS, params: { _meta: meta, structuredContent } });

const STATUS = Object.freeze({ call_id: "anruf_1", to: "+34911234567", recipient_name: "Salón Mía", objective: "Reservar una mesa para dos.", duration_s: 5, failure_reason: null });
const AUSWERTUNG = Object.freeze({
  call_id: "anruf_1",
  result_summary: "Mesa reservada para el jueves.",
  result_pending: false,
  failure_reason: null,
  reached: "person",
  outcome: "Mesa reservada",
  next_steps: ["assistant", "customer", "counterparty", null].map((who) => ({ who, what: "Llegar a las ocho.", until: null })),
  transcript: [
    { role: "agent", text: "Hola." },
    { role: "counterparty", text: "Dígame." },
  ],
});

const ANRUFFOLGEN = Object.freeze({
  gelungen: [
    { ...STATUS, status: "queued", last_transcript_lines: [] },
    { ...STATUS, status: "dialing", last_transcript_lines: [] },
    { ...STATUS, status: "in_progress", last_transcript_lines: [{ role: "agent", text: "Hola." }] },
    { ...STATUS, status: "completed", last_transcript_lines: [] },
    AUSWERTUNG,
  ],
  nichtAngenommen: [
    { ...STATUS, status: "dialing", last_transcript_lines: [] },
    { ...STATUS, status: "failed", failure_reason: "no-answer", last_transcript_lines: [] },
    { ...AUSWERTUNG, failure_reason: "no-answer", reached: "nobody" },
  ],
  mailbox: [
    { ...STATUS, status: "in_progress", last_transcript_lines: [] },
    { ...STATUS, status: "completed", last_transcript_lines: [] },
    { ...AUSWERTUNG, reached: "mailbox" },
  ],
  keinePerson: [
    { ...STATUS, status: "completed", last_transcript_lines: [] },
    { ...AUSWERTUNG, reached: "nobody" },
  ],
  ohneSchritte: [
    { ...STATUS, status: "completed", last_transcript_lines: [] },
    { ...AUSWERTUNG, next_steps: [], no_next_steps: true },
  ],
  abgebrochen: [
    { ...STATUS, status: "dialing", last_transcript_lines: [] },
    { ...STATUS, status: "cancelled", last_transcript_lines: [] },
  ],
});

test("Ergebnisbestand: die Anrufkarte bringt die englischen Ergebnissaetze als zweiten Schluesselbestand mit", () => {
  assert.ok(ERGEBNIS_SCHLUESSEL.length > 0, "die Anrufkarte kennt die englischen Ergebnissaetze aus ERGEBNIS_SCHLUESSEL");
});

for (const sprache of TESTSPRACHEN) {
  for (const [name, folge] of Object.entries(ANRUFFOLGEN)) {
    test(`Anrufkarte ${sprache} (${name}): in keinem Zustand steht englischer Text aus dem Schluesselbestand`, () => {
      const karte = anrufkarte();
      for (const [schritt, daten] of folge.entries()) {
        ergebnis(karte, anrufMeta(sprache), daten);
        assert.deepEqual(englischeReste(karte), [], `${sprache}, Schritt ${String(schritt + 1)}: Beschriftungen kommen aus hermes/labels`);
      }
      if (["mailbox", "keinePerson"].includes(name)) {
        const erreicht = beschriftungenFuer(sprache)[name === "mailbox" ? "Only a voicemail box" : "Nobody"];
        assert.deepEqual(zeilenIm(karte.wurzel.querySelector("[data-fach]")), [erreicht, AUSWERTUNG.result_summary], `${sprache}: wer erreicht wurde, steht mit dem Text aus hermes/labels da`);
      }
    });
  }

  test(`Anrufkarte ${sprache}: die nächsten Schritte und ihr Knopf stehen ohne englischen Text aus dem Schluesselbestand`, () => {
    const karte = anrufkarte();
    for (const daten of ANRUFFOLGEN.gelungen) ergebnis(karte, anrufMeta(sprache), daten);
    const knopf = karte.wurzel.querySelector("[data-steps-toggle]");
    assert.ok(knopf, "Unten rechts steht kein Knopf für die nächsten Schritte");
    assert.equal(knopf.textContent, beschriftungenFuer(sprache)["{n} next steps"].replace("{n}", "4"));
    knopf.click();
    assert.deepEqual(englischeReste(karte), []);
  });

  test(`Anrufliste ${sprache}: Kopf, Richtung und Status stehen ohne englischen Text aus dem Schluesselbestand`, () => {
    const liste = anrufliste();
    const calls = [
      { direction: "outbound", counterparty: "+34911234567", status: "completed", startedAt: "jue 10/12 14:30", summary: "Mesa reservada." },
      { direction: "inbound", counterparty: "", status: "in_progress", startedAt: "jue 10/12 15:00" },
      { direction: "outbound", counterparty: "+34911234568", status: "failed", startedAt: "jue 10/12 16:00" },
    ];
    ergebnis(liste, anrufMeta(sprache), { calls });
    assert.deepEqual(englischeReste(liste), [], `${sprache}: Beschriftungen der Liste kommen aus hermes/labels`);
  });

  test(`Anrufliste ${sprache}: eine leere Liste nennt keinen englischen Text aus dem Schluesselbestand`, () => {
    const liste = anrufliste();
    ergebnis(liste, anrufMeta(sprache), { calls: [] });
    assert.deepEqual(englischeReste(liste), [], `${sprache}: leere Liste`);
  });

  test(`Anrufkarte ${sprache}: die Beschriftung bleibt in der Anrufsprache, auch wenn der Host de-DE meldet und auf en-US wechselt`, () => {
    const karte = anrufkarte();
    karte.melde({ jsonrpc: "2.0", id: UI_INITIALIZE_ID, result: { hostContext: { locale: "de-DE" } } });
    ergebnis(karte, anrufMeta(sprache), { ...STATUS, status: "completed", last_transcript_lines: [] });
    karte.melde({ jsonrpc: "2.0", method: HOST_KONTEXT_GEAENDERT, params: { locale: "en-US" } });
    const erwartet = beschriftungenFuer(sprache);
    const kopf = erwartet["The call to {name} has ended."].replace("{name}", STATUS.recipient_name);
    assert.equal(karte.wurzel.querySelector("[data-hud-phase]").textContent, kopf, "Kopf in der Anrufsprache");
    assert.deepEqual(englischeReste(karte), [], "keine Beschriftung faellt auf die Hostsprache oder Englisch");
    assert.equal(karte.wurzel.lang, sprache, "lang ist die Anrufsprache, nicht die des Hosts");
  });

  test(`Anrufliste ${sprache}: die Beschriftung bleibt in der Anrufsprache, auch wenn der Host de-DE meldet und auf en-US wechselt`, () => {
    const liste = anrufliste();
    liste.melde({ jsonrpc: "2.0", id: UI_INITIALIZE_ID, result: { hostContext: { locale: "de-DE" } } });
    ergebnis(liste, anrufMeta(sprache), { calls: [{ direction: "outbound", counterparty: "+34911234567", status: "completed", startedAt: "jue 10/12 14:30" }] });
    liste.melde({ jsonrpc: "2.0", method: HOST_KONTEXT_GEAENDERT, params: { locale: "en-US" } });
    const [zeile] = liste.wurzel.querySelector('[data-mcp="calls"]').children;
    const erwartet = beschriftungenFuer(sprache);
    assert.equal(zeile.querySelector('[data-field="status"]').textContent, erwartet.Completed, "Status in der Anrufsprache");
    assert.equal(zeile.querySelector('[data-field="direction"]').textContent, erwartet.Outbound, "Richtung in der Anrufsprache");
  });
}

for (const sprache of TESTSPRACHEN) {
  test(`Statuskarte ${sprache}: die Anzahl der Anrufe steht mit dem Text aus hermes/labels, nicht englisch`, () => {
    const anrufeImMonat = 3;
    const karte = statuskarte();
    karte.wurzel.querySelector('[data-mcp="callsThisMonth"]').textContent = String(anrufeImMonat);
    ergebnis(karte, anrufMeta(sprache), {});
    const erwartet = beschriftungenFuer(sprache)["{n} this month"].replace("{n}", String(anrufeImMonat));
    assert.equal(karte.wurzel.querySelector('[data-mcp="callsThisMonth"]').textContent, erwartet, `${sprache}: das Skript der Statuskarte beschriftet die Anzahl ueber HermesI18n`);
  });
}

test("Kriterium 9: die Anrufliste mit language de zeigt startedAt jeder Zeile im Format der Anfrage, aus der ISO-Zeit", () => {
  const FORMAT_DER_LISTE = { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" };
  const zeiten = ["2026-11-18T10:00:00.000Z", "2026-12-10T13:30:00.000Z", "2026-12-24T23:05:00.000Z"];
  const liste = anrufliste();
  const calls = zeiten.map((startedAt, nummer) => ({ direction: "outbound", counterparty: `+3491123456${String(nummer)}`, status: "completed", startedAt }));
  ergebnis(liste, { [SPRACHE]: "de" }, { calls });
  const zeilen = liste.wurzel.querySelector('[data-mcp="calls"]').children;
  const zellen = zeilen.map((zeile) => zeile.querySelector('[data-field="startedAt"]').textContent);
  assert.deepEqual(
    zellen,
    zeiten.map((iso) => new Date(iso).toLocaleString("de", FORMAT_DER_LISTE)),
    "die Liste formatiert die ISO-Zeit in der Sprache der Anfrage (de) und der Zeitzone des Geraets",
  );
});

test("Anrufkarte: ohne mitgelieferte Beschriftungen zeigt sie die englischen Schluessel, auch fuer de, es gibt kein eingechecktes Woerterbuch", () => {
  const karte = anrufkarte();
  ergebnis(karte, { [SPRACHE]: "de" }, { ...STATUS, recipient_name: null, status: "completed", last_transcript_lines: [] });
  assert.equal(karte.wurzel.querySelector("[data-hud-phase]").textContent, "The call has ended.");
  assert.equal(karte.fenster.HermesI18n.uebersetze("Duration"), "Duration");
});

test("Anrufkarte: aus hermes/labels gelten nur Texte zu bekannten Schluesseln, ein Nicht-Text zaehlt nicht, HTML bleibt Text", () => {
  const karte = anrufkarte();
  const beschriftungen = { ...beschriftungenFuer("es"), "The call has ended.": "<b>Hecho</b>", Duration: 7, "Erfundener Schluessel": "inventado" };
  ergebnis(karte, { [SPRACHE]: "es", [BESCHRIFTUNGEN]: beschriftungen }, { ...STATUS, recipient_name: null, status: "completed", last_transcript_lines: [] });
  const kopf = karte.wurzel.querySelector("[data-hud-phase]");
  assert.equal(kopf.textContent, "<b>Hecho</b>", "der Wert steht als Text im Kopf");
  assert.deepEqual(kopf.kinder, [], "aus dem Wert entsteht kein Element");
  assert.equal(karte.fenster.HermesI18n.uebersetze("Duration"), "Duration", "ein Nicht-Text gilt nicht, der Schluessel bleibt");
  assert.equal(karte.fenster.HermesI18n.uebersetze("Erfundener Schluessel"), "Erfundener Schluessel", "ein unbekannter Schluessel wird nicht uebernommen");
});
