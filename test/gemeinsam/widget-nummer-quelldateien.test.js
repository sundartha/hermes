import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { widgetSeite } from "../../src/ui/registry.ts";
import { fluegelBrowser } from "../helpers/fluegel-browser.js";
import { woerterbuch } from "../helpers/widget-uebersetzung.js";
import { skriptbloecke } from "./hilfe-7235-widgets.js";

const KARTE = "my-number";
const KARTE_MODUL = "src/ui/widgets/my-number/karte.ts";
const RUFNUMMER_MODUL = "src/ui/widgets/gemeinsam/rufnummer.ts";
const ALTE_DATEI = new URL("../../src/ui/widgets/my-number.html", import.meta.url);
const FLUEGEL_PX = 48;
const WERKZEUGERGEBNIS = "ui/notifications/tool-result";
const SPRACHE_META_KEY = "hermes/locale";
const BESCHRIFTUNGEN_META_KEY = "hermes/labels";
const BRUECKE = "function handleHostMessage";
const TEXT_BEOBACHTUNG = { childList: true, characterData: true, subtree: true };
const OHNE_NUMMER = "—";
const NUMMER_OHNE_LEERZEICHEN = "+492115550142";
const NUMMER_IN_GRUPPEN = ["+49", "211", "555", "01", "42"];

const karte = await import("../../src/ui/widgets/my-number/karte.ts").catch(() => ({}));
const rufnummer = await import("../../src/ui/widgets/gemeinsam/rufnummer.ts").catch(() => ({}));

function funktion(name, modul = karte, pfad = KARTE_MODUL) {
  assert.equal(typeof modul[name], "function", `${pfad} stellt ${name} bereit`);
  return modul[name];
}

function versuche(ablauf) {
  try {
    return ablauf();
  } catch (fehler) {
    return fehler;
  }
}

function knoten(tag = "span", text = "") {
  const element = {
    tag,
    text,
    beobachter: [],
    attribute: {},
    kinder: [],
    style: {},
    classList: { toggle() {} },
    get firstChild() {
      return element.kinder[0] ?? null;
    },
    get textContent() {
      return element.kinder.length ? element.kinder.map((kind) => kind.textContent).join("") : element.text;
    },
    set textContent(wert) {
      element.text = String(wert);
      element.kinder = [];
    },
    setAttribute: (name, wert) => {
      element.attribute[name] = String(wert);
    },
    getAttribute: (name) => element.attribute[name] ?? null,
    appendChild: (kind) => {
      element.kinder.push(kind);
      return kind;
    },
    removeChild: (kind) => {
      element.kinder = element.kinder.filter((anderes) => anderes !== kind);
      return kind;
    },
    aendere: (neu) => {
      element.text = String(neu);
      element.kinder = [];
      for (const { rueckruf } of element.beobachter) rueckruf([]);
    },
  };
  return element;
}

function beobachterKlasse() {
  return class Beobachter {
    constructor(rueckruf) {
      this.rueckruf = rueckruf;
    }

    observe(ziel, optionen) {
      ziel.beobachter.push({ rueckruf: this.rueckruf, optionen });
    }
  };
}

function ziffernknoten(huelle) {
  return huelle.kinder[0] ?? knoten("fehlt");
}

function anzeige(ziel) {
  const ziffern = ziel.kinder.map(ziffernknoten);
  return {
    spannen: ziel.kinder.map((huelle) => ({ tag: huelle.tag, ariaHidden: huelle.attribute["aria-hidden"], innen: huelle.kinder.map((kind) => kind.tag) })),
    gruppen: ziffern.map((ziffer) => ziffer.textContent),
    verzoegerung: ziffern.map((ziffer) => ziffer.style.animationDelay),
    label: ziel.attribute["aria-label"],
  };
}

function nummernseite(text) {
  const quelle = knoten("span", text);
  const ziel = knoten("p");
  ziel.appendChild(knoten("span", OHNE_NUMMER));
  const auswahl = { '[data-mcp="number"]': quelle, ".nummer": ziel };
  const dokument = { querySelector: (selektor) => auswahl[selektor] ?? null, createElement: (tag) => knoten(tag) };
  funktion("nummerZeigen")(dokument, beobachterKlasse());
  return { quelle, ziel, anzeige: () => anzeige(ziel) };
}

test("Kriterium 6: gruppen aus gemeinsam/rufnummer.ts gliedert eine Nummer nach Vorwahl, Dreier- und Zweiergruppen", () => {
  const gruppen = funktion("gruppen", rufnummer, RUFNUMMER_MODUL);
  const tabelle = [
    ["+49 211 5550142", ["+49", "211", "5550142"]],
    ["+492115550142", ["+49", "211", "555", "01", "42"]],
    ["+14155550100", ["+1", "415", "555", "01", "00"]],
    ["+49211555123", ["+49", "211", "555", "123"]],
    ["+352661234567", ["+352", "661", "234", "567"]],
    ["+420601234567", ["+420", "601", "234", "567"]],
    ["+79161234567", ["+7", "916", "123", "45", "67"]],
    ["+493012345678", ["+49", "301", "234", "56", "78"]],
    ["+4915112345678", ["+49", "151", "123", "456", "78"]],
    ["+49711123456", ["+49", "711", "123", "456"]],
    ["+34911234567", ["+34", "911", "234", "567"]],
    ["+4930555", ["+4930555"]],
    ["+0123456789", ["+0123456789"]],
    ["", [OHNE_NUMMER]],
    ["   ", [OHNE_NUMMER]],
    ["abc", ["abc"]],
  ];
  for (const [text, erwartet] of tabelle) assert.deepEqual(gruppen(text), erwartet, `gruppen(${JSON.stringify(text)})`);
});

test("Kriterium 7: nummerZeigen setzt die Gruppen schon beim Aufruf als Spannen mit 70 ms Abstand und aria-label", () => {
  const seite = nummernseite(NUMMER_OHNE_LEERZEICHEN);
  const stand = seite.anzeige();
  assert.deepEqual(stand.gruppen, NUMMER_IN_GRUPPEN, "der alte Inhalt von .nummer ist durch die Gruppen ersetzt");
  assert.deepEqual(stand.verzoegerung, ["0ms", "70ms", "140ms", "210ms", "280ms"]);
  assert.deepEqual(new Set(stand.spannen.map(JSON.stringify)), new Set([JSON.stringify({ tag: "span", ariaHidden: "true", innen: ["i"] })]), "je Gruppe ein <span aria-hidden=\"true\"><i>…</i></span>");
  assert.equal(stand.label, NUMMER_IN_GRUPPEN.join(" "));
  assert.deepEqual(seite.quelle.beobachter.map(({ optionen }) => optionen), [TEXT_BEOBACHTUNG], "die Nummer wird auf Textänderungen beobachtet");
});

test("Kriterium 7: nummerZeigen setzt die Gruppen nach jeder Textänderung neu, ohne Nummer einen Strich", () => {
  const seite = nummernseite(OHNE_NUMMER);
  assert.deepEqual(seite.anzeige().gruppen, [OHNE_NUMMER]);
  seite.quelle.aendere("+49 211 5550142");
  assert.deepEqual(seite.anzeige().gruppen, ["+49", "211", "5550142"]);
  assert.deepEqual(seite.anzeige().verzoegerung, ["0ms", "70ms", "140ms"]);
  assert.equal(seite.anzeige().label, "+49 211 5550142");
  seite.quelle.aendere("");
  assert.deepEqual(seite.anzeige().gruppen, [OHNE_NUMMER], "ohne Nummer steht ein Strich");
  assert.equal(seite.anzeige().label, OHNE_NUMMER);
});

async function ausgelieferteRessource() {
  const ressourcen = [];
  const server = {
    registerTool() {},
    registerResource(...argumente) {
      const [name, uri, , lesen] = argumente;
      ressourcen.push({ name, uri, lesen });
    },
  };
  registerTools(server, mitTexterzeugung({ uiHost: { enabled: true }, language: "en" }));
  const ressource = ressourcen.find(({ name }) => name === KARTE);
  assert.ok(ressource, "die Karte my-number ist als MCP-Ressource registriert");
  const { contents } = await ressource.lesen();
  return { uri: ressource.uri, html: contents[0].text };
}

const AUSGELIEFERT = await ausgelieferteRessource();

test("Kriterium 2: die ausgelieferte Karte hat genau das Kartenskript aus start.ts und danach die Brücke, im <head> kein Skript", () => {
  const { html } = AUSGELIEFERT;
  const kennung = createHash("sha256").update(html, "utf8").digest("hex");
  assert.equal(AUSGELIEFERT.uri, `ui://hermes/${KARTE}/${kennung}.html`, "die MCP-Ressource nennt die Kennung aus den ausgelieferten Bytes");
  const seite = versuche(() => widgetSeite(KARTE));
  assert.equal(typeof seite, "string", "widgetSeite(my-number) baut die Karte aus src/ui/widgets/my-number/");
  const bloecke = skriptbloecke(html);
  assert.equal(bloecke.length, 2, "genau zwei Skriptblöcke: Kartenskript und Brücke");
  assert.deepEqual(skriptbloecke(seite), [bloecke[0]], "der erste Block ist das Skript, das widgetSeite aus start.ts baut");
  assert.ok(bloecke[1].includes(BRUECKE), "der zweite Block ist die Brücke");
  assert.ok(!bloecke[0].includes(BRUECKE), "nur die Brücke hat handleHostMessage");
  assert.ok(!html.slice(0, html.indexOf("<body")).includes("<script"), "im <head> steht kein Skript");
  assert.equal(existsSync(ALTE_DATEI), false, "src/ui/widgets/my-number.html gibt es nicht mehr");
});

function fluegelPlatz(html) {
  return /<[^>]*\bdata-wing-canvas\b[^>]*>/.exec(html)?.[0] ?? "";
}

test("Kriterium 8: der Flügel-Platz der ausgelieferten Karte my-number trägt data-wing-size=48", () => {
  const platz = fluegelPlatz(AUSGELIEFERT.html);
  assert.ok(platz, "die Karte hat einen Flügel-Platz mit data-wing-canvas");
  assert.match(platz, new RegExp(`\\bdata-wing-size="${String(FLUEGEL_PX)}"`), "der Flügel-Platz trägt data-wing-size=48");
});

function beschriftungsknoten(schluessel) {
  const element = knoten("p", schluessel);
  element.setAttribute("data-i18n", schluessel);
  return element;
}

function ausgelieferteKarte(nummer) {
  const html = AUSGELIEFERT.html;
  const bloecke = skriptbloecke(html);
  assert.equal(bloecke.length, 2, "die ausgelieferte Karte hat genau zwei Skriptblöcke, zuerst das Kartenskript, dann die Brücke");
  const [kartenskript] = bloecke;
  const browser = fluegelBrowser({ pixelDichte: 1 });
  const groesse = /\bdata-wing-size="([^"]*)"/.exec(fluegelPlatz(html))?.[1];
  const nummernfeld = knoten("p");
  nummernfeld.appendChild(knoten("span", OHNE_NUMMER));
  const teile = {
    quelle: knoten("span", nummer),
    nummernfeld,
    platz: Object.assign(knoten(), { dataset: groesse === undefined ? {} : { wingSize: groesse } }),
    fluegel: knoten(),
    bild: Object.assign(knoten("img"), { src: "data:image/png;base64,fluegel" }),
    hinweis: knoten("div"),
    stand: knoten("p"),
  };
  const auswahl = {
    '[data-mcp="number"]': teile.quelle,
    ".nummer": teile.nummernfeld,
    "[data-wing-canvas]": teile.platz,
    ".wing": teile.fluegel,
    ".wing img": teile.bild,
    ".hinweis": teile.hinweis,
    '[data-mcp="numberStatusText"]': teile.stand,
  };
  const beschriftungen = [...new Set([...html.matchAll(/data-i18n="([^"]+)"/g)].map(([, schluessel]) => schluessel))].map(beschriftungsknoten);
  const hoerer = [];
  const leinwand = browser.fenster.document.createElement("canvas");
  const fenster = {
    ...browser.fenster,
    MutationObserver: beobachterKlasse(),
    Image: class {
      constructor() {
        this.onload = null;
        this.src = "";
      }
    },
    addEventListener: (art, rueckruf) => art === "message" && hoerer.push(rueckruf),
  };
  fenster.window = fenster;
  fenster.document = {
    ...browser.fenster.document,
    documentElement: { lang: "en", beobachter: [] },
    readyState: "complete",
    createElement: (tag) => (tag === "canvas" ? leinwand : knoten(tag)),
    querySelector: (selektor) => auswahl[selektor] ?? null,
    querySelectorAll: (selektor) => (selektor === "[data-i18n]" ? beschriftungen : []),
  };
  vm.createContext(fenster);
  vm.runInContext(kartenskript, fenster);
  const werkzeugergebnis = (meta) => {
    for (const rueckruf of hoerer) rueckruf({ data: { method: WERKZEUGERGEBNIS, params: { _meta: meta } } });
  };
  return { ...teile, fenster, leinwand, beschriftungen, werkzeugergebnis };
}

test("Kriterium 12: das ausgelieferte Kartenskript setzt HermesI18n, das jeden Schlüssel kennt und die mitgelieferten Texte zeigt", () => {
  const { WIDGET_SCHLUESSEL, ERGEBNIS_SCHLUESSEL } = woerterbuch();
  const seite = ausgelieferteKarte(OHNE_NUMMER);
  const api = seite.fenster.HermesI18n;
  assert.equal(typeof api?.uebersetze, "function", "das Kartenskript setzt window.HermesI18n");
  const schluesselListe = [...WIDGET_SCHLUESSEL, ...ERGEBNIS_SCHLUESSEL];
  const probe = (schluessel) => `«${schluessel}»`;
  seite.werkzeugergebnis({
    [SPRACHE_META_KEY]: "es",
    [BESCHRIFTUNGEN_META_KEY]: Object.fromEntries(schluesselListe.map((schluessel) => [schluessel, probe(schluessel)])),
  });
  assert.deepEqual(schluesselListe.filter((schluessel) => api.uebersetze(schluessel) !== probe(schluessel)), [], "HermesI18n kennt jeden Schlüssel des Wörterbuchs");
  assert.ok(seite.beschriftungen.length > 0, "die Karte hat Beschriftungen mit data-i18n");
  for (const beschriftung of seite.beschriftungen) {
    assert.equal(beschriftung.text, probe(beschriftung.getAttribute("data-i18n")), "die Beschriftung zeigt den mitgelieferten Text");
  }
});

test("Kriterium 12: das ausgelieferte Kartenskript hängt den Flügel 48 × 48 px ein und blendet .wing aus", () => {
  const seite = ausgelieferteKarte(OHNE_NUMMER);
  assert.ok(seite.platz.kinder.includes(seite.leinwand), "in [data-wing-canvas] hängt eine Leinwand");
  assert.equal(seite.leinwand.style.width, `${String(FLUEGEL_PX)}px`);
  assert.equal(seite.leinwand.style.height, `${String(FLUEGEL_PX)}px`);
  assert.equal(seite.leinwand.width, FLUEGEL_PX, "bei Pixeldichte 1 ist die Leinwand 48 breit");
  assert.equal(seite.leinwand.height, FLUEGEL_PX, "bei Pixeldichte 1 ist die Leinwand 48 hoch");
  assert.equal(seite.fluegel.style.display, "none", "das ruhende Bild .wing ist ausgeblendet");
});

test("Kriterium 12: im ausgelieferten Kartenskript zeigt .nummer die Gruppen der Nummer, beim Start und nach einer Änderung", () => {
  const start = ausgelieferteKarte(NUMMER_OHNE_LEERZEICHEN);
  assert.deepEqual(anzeige(start.nummernfeld).gruppen, NUMMER_IN_GRUPPEN, "beim Start stehen die Gruppen als Spannen");
  assert.equal(anzeige(start.nummernfeld).label, NUMMER_IN_GRUPPEN.join(" "));
  const seite = ausgelieferteKarte(OHNE_NUMMER);
  assert.deepEqual(anzeige(seite.nummernfeld).gruppen, [OHNE_NUMMER], "ohne Nummer ein Strich");
  seite.quelle.aendere(NUMMER_OHNE_LEERZEICHEN);
  const stand = anzeige(seite.nummernfeld);
  assert.deepEqual(stand.gruppen, NUMMER_IN_GRUPPEN, "nach der Änderung stehen die Gruppen als Spannen");
  assert.deepEqual(new Set(stand.spannen.map(JSON.stringify)), new Set([JSON.stringify({ tag: "span", ariaHidden: "true", innen: ["i"] })]));
  assert.equal(stand.label, NUMMER_IN_GRUPPEN.join(" "), "aria-label liest die Gruppen mit Leerzeichen vor");
});
