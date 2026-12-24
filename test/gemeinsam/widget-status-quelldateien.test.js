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

const KARTE = "agent-status";
const KARTE_MODUL = "src/ui/widgets/agent-status/karte.ts";
const ALTE_DATEI = new URL("../../src/ui/widgets/agent-status.html", import.meta.url);
const FLUEGEL_PX = 48;
const WERKZEUGERGEBNIS = "ui/notifications/tool-result";
const SPRACHE_META_KEY = "hermes/locale";
const BESCHRIFTUNGEN_META_KEY = "hermes/labels";
const BRUECKE = "function handleHostMessage";
const TEXT_BEOBACHTUNG = { childList: true, characterData: true, subtree: true };
const SPRACH_BEOBACHTUNG = { attributes: true, attributeFilter: ["lang"] };
const MONATSZEILE = "{n} this month";

const karte = await import("../../src/ui/widgets/agent-status/karte.ts").catch(() => ({}));

function funktion(name) {
  assert.equal(typeof karte[name], "function", `${KARTE_MODUL} stellt ${name} bereit`);
  return karte[name];
}

function versuche(ablauf) {
  try {
    return ablauf();
  } catch (fehler) {
    return fehler;
  }
}

function knoten(text = "") {
  const element = {
    text,
    beobachter: [],
    klassen: new Set(),
    eigenschaften: {},
    kinder: [],
    style: {},
    classList: {
      toggle: (name, an) => (an ? element.klassen.add(name) : element.klassen.delete(name)),
    },
    get textContent() {
      return element.text;
    },
    set textContent(wert) {
      element.text = String(wert);
    },
    appendChild: (kind) => {
      element.kinder.push(kind);
      return kind;
    },
    removeChild: (kind) => kind,
    aendere: (neu) => {
      element.text = String(neu);
      for (const { rueckruf } of element.beobachter) rueckruf([]);
    },
  };
  element.style.setProperty = (name, wert) => {
    element.eigenschaften[name] = wert;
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

function wurzelknoten() {
  const wurzel = { sprache: "", beobachter: [] };
  Object.defineProperty(wurzel, "lang", {
    get: () => wurzel.sprache,
    set: (wert) => {
      wurzel.sprache = wert;
      for (const { rueckruf } of wurzel.beobachter) rueckruf([]);
    },
  });
  return wurzel;
}

function nutzungsseite(text) {
  const teile = { quelle: knoten(text), nutzung: knoten(), balken: knoten() };
  const auswahl = { '[data-mcp="planUsagePercent"]': teile.quelle, ".nutzung": teile.nutzung, ".balken": teile.balken };
  const dokument = { documentElement: wurzelknoten(), querySelector: (selektor) => auswahl[selektor] ?? null };
  funktion("nutzungZeigen")(dokument, beobachterKlasse());
  const stand = () => ({ wert: teile.balken.eigenschaften["--wert"], bereit: teile.nutzung.klassen.has("bereit") });
  return { ...teile, stand };
}

function anrufseite(text, fenster = {}) {
  const anrufe = knoten(text);
  const wurzel = wurzelknoten();
  const dokument = { documentElement: wurzel, querySelector: (selektor) => (selektor === '[data-mcp="callsThisMonth"]' ? anrufe : null) };
  funktion("anrufeZeigen")(dokument, beobachterKlasse(), fenster);
  return { anrufe, wurzel };
}

test("Kriterium 3: prozent liest nur eine nicht negative Dezimalzahl und begrenzt sie auf 100", () => {
  const prozent = funktion("prozent");
  const tabelle = [
    ["42", 42],
    [" 7.5 ", 7.5],
    ["130", 100],
    ["—", null],
    ["", null],
    ["abc", null],
    ["1e3", null],
    ["-5", null],
  ];
  for (const [text, erwartet] of tabelle) assert.equal(prozent(text), erwartet, `prozent(${JSON.stringify(text)})`);
});

test("Kriterium 4: nutzungZeigen setzt --wert und bereit schon beim Aufruf und nach jeder Textänderung", () => {
  const seite = nutzungsseite("38");
  assert.deepEqual(seite.stand(), { wert: "38%", bereit: true }, "beim Aufruf steht der Balken beim Wert");
  assert.deepEqual(seite.quelle.beobachter.map(({ optionen }) => optionen), [TEXT_BEOBACHTUNG], "die Quelle wird auf Textänderungen beobachtet");
  seite.quelle.aendere("—");
  assert.deepEqual(seite.stand(), { wert: "0%", bereit: false }, "ohne Zahl 0 % und nicht bereit");
  seite.quelle.aendere("137");
  assert.deepEqual(seite.stand(), { wert: "100%", bereit: true }, "über 100 auf 100 % begrenzt");
  assert.deepEqual(nutzungsseite("—").stand(), { wert: "0%", bereit: false }, "ohne Zahl beim Aufruf 0 % und nicht bereit");
});

test("Kriterium 5: anrufeZeigen lässt die Zeile beim Aufruf stehen und schreibt nach einer Zahl den Monatssatz, ohne HermesI18n englisch", () => {
  const seite = anrufseite("5");
  assert.equal(seite.anrufe.text, "5", "beim Aufruf bleibt der Text unverändert");
  assert.deepEqual(seite.anrufe.beobachter.map(({ optionen }) => optionen), [TEXT_BEOBACHTUNG], "die Anrufzahl wird auf Textänderungen beobachtet");
  seite.anrufe.aendere("19");
  assert.equal(seite.anrufe.text, "19 this month");
  seite.anrufe.aendere("  7 ");
  assert.equal(seite.anrufe.text, "7 this month");
});

test("Kriterium 5: Text, der nicht nur aus Ziffern besteht, bleibt stehen", () => {
  const seite = anrufseite("—");
  for (const text of ["—", "x19", "1.5", ""]) {
    seite.anrufe.aendere(text);
    assert.equal(seite.anrufe.text, text, `${JSON.stringify(text)} bleibt stehen`);
  }
});

test("Kriterium 5: anrufeZeigen übersetzt über HermesI18n und setzt die Zeile nach einem Wechsel von lang neu", () => {
  const saetze = { de: "{n} in diesem Monat", fr: "{n} ce mois-ci" };
  const i18n = { sprache: "de", uebersetze: (schluessel) => (schluessel === MONATSZEILE ? saetze[i18n.sprache] : schluessel) };
  const seite = anrufseite("—", { HermesI18n: i18n });
  seite.anrufe.aendere("19");
  assert.equal(seite.anrufe.text, "19 in diesem Monat");
  assert.deepEqual(seite.wurzel.beobachter.map(({ optionen }) => optionen), [SPRACH_BEOBACHTUNG], "documentElement wird auf lang beobachtet");
  i18n.sprache = "fr";
  seite.wurzel.lang = "fr";
  assert.equal(seite.anrufe.text, "19 ce mois-ci", "nach dem Sprachwechsel steht die neue Übersetzung");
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
  assert.ok(ressource, "die Karte agent-status ist als MCP-Ressource registriert");
  const { contents } = await ressource.lesen();
  return { uri: ressource.uri, html: contents[0].text };
}

const AUSGELIEFERT = await ausgelieferteRessource();

test("Kriterium 1: die ausgelieferte Karte hat genau das Kartenskript aus start.ts und danach die Brücke, im <head> kein Skript", () => {
  const { html } = AUSGELIEFERT;
  const kennung = createHash("sha256").update(html, "utf8").digest("hex");
  assert.equal(AUSGELIEFERT.uri, `ui://hermes/${KARTE}/${kennung}.html`, "die MCP-Ressource nennt die Kennung aus den ausgelieferten Bytes");
  const seite = versuche(() => widgetSeite(KARTE));
  assert.equal(typeof seite, "string", "widgetSeite(agent-status) baut die Karte aus src/ui/widgets/agent-status/");
  const bloecke = skriptbloecke(html);
  assert.equal(bloecke.length, 2, "genau zwei Skriptblöcke: Kartenskript und Brücke");
  assert.deepEqual(skriptbloecke(seite), [bloecke[0]], "der erste Block ist das Skript, das widgetSeite aus start.ts baut");
  assert.ok(bloecke[1].includes(BRUECKE), "der zweite Block ist die Brücke");
  assert.ok(!bloecke[0].includes(BRUECKE), "nur die Brücke hat handleHostMessage");
  assert.ok(!html.slice(0, html.indexOf("<body")).includes("<script"), "im <head> steht kein Skript");
  assert.equal(existsSync(ALTE_DATEI), false, "src/ui/widgets/agent-status.html gibt es nicht mehr");
});

function fluegelPlatz(html) {
  return /<[^>]*\bdata-wing-canvas\b[^>]*>/.exec(html)?.[0] ?? "";
}

test("Kriterium 8: der Flügel-Platz der ausgelieferten Karte trägt data-wing-size=48", () => {
  const platz = fluegelPlatz(AUSGELIEFERT.html);
  assert.ok(platz, "die Karte hat einen Flügel-Platz mit data-wing-canvas");
  assert.match(platz, new RegExp(`\\bdata-wing-size="${String(FLUEGEL_PX)}"`), "der Flügel-Platz trägt data-wing-size=48");
});

function beschriftungsknoten(schluessel) {
  const element = knoten(schluessel);
  element.getAttribute = (name) => (name === "data-i18n" ? schluessel : null);
  return element;
}

function ausgelieferteKarte() {
  const html = AUSGELIEFERT.html;
  const bloecke = skriptbloecke(html);
  assert.equal(bloecke.length, 2, "die ausgelieferte Karte hat genau zwei Skriptblöcke, zuerst das Kartenskript, dann die Brücke");
  const [kartenskript] = bloecke;
  const browser = fluegelBrowser({ pixelDichte: 1 });
  const groesse = /\bdata-wing-size="([^"]*)"/.exec(fluegelPlatz(html))?.[1];
  const teile = {
    quelle: knoten("—"),
    nutzung: knoten(),
    balken: knoten(),
    anrufe: knoten("—"),
    platz: Object.assign(knoten(), { dataset: groesse === undefined ? {} : { wingSize: groesse } }),
    fluegel: knoten(),
    bild: Object.assign(knoten(), { src: "data:image/png;base64,fluegel" }),
  };
  const auswahl = {
    '[data-mcp="planUsagePercent"]': teile.quelle,
    ".nutzung": teile.nutzung,
    ".balken": teile.balken,
    '[data-mcp="callsThisMonth"]': teile.anrufe,
    "[data-wing-canvas]": teile.platz,
    ".wing": teile.fluegel,
    ".wing img": teile.bild,
  };
  const beschriftungen = [...new Set([...html.matchAll(/data-i18n="([^"]+)"/g)].map(([, schluessel]) => schluessel))].map(beschriftungsknoten);
  const hoerer = [];
  const wurzel = wurzelknoten();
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
    documentElement: wurzel,
    readyState: "complete",
    querySelector: (selektor) => auswahl[selektor] ?? null,
    querySelectorAll: (selektor) => (selektor === "[data-i18n]" ? beschriftungen : []),
  };
  vm.createContext(fenster);
  vm.runInContext(kartenskript, fenster);
  const leinwand = browser.fenster.document.createElement("canvas");
  const werkzeugergebnis = (meta) => {
    for (const rueckruf of hoerer) rueckruf({ data: { method: WERKZEUGERGEBNIS, params: { _meta: meta } } });
  };
  return { ...teile, fenster, leinwand, beschriftungen, werkzeugergebnis };
}

test("Kriterium 11: das ausgelieferte Kartenskript setzt HermesI18n, das jeden Schlüssel kennt und die mitgelieferten Texte zeigt", () => {
  const { WIDGET_SCHLUESSEL, ERGEBNIS_SCHLUESSEL } = woerterbuch();
  const seite = ausgelieferteKarte();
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

test("Kriterium 11: das ausgelieferte Kartenskript hängt den Flügel 48 × 48 px ein und blendet .wing aus", () => {
  const seite = ausgelieferteKarte();
  assert.ok(seite.platz.kinder.includes(seite.leinwand), "in [data-wing-canvas] hängt eine Leinwand");
  assert.equal(seite.leinwand.style.width, `${String(FLUEGEL_PX)}px`);
  assert.equal(seite.leinwand.style.height, `${String(FLUEGEL_PX)}px`);
  assert.equal(seite.leinwand.width, FLUEGEL_PX, "bei Pixeldichte 1 ist die Leinwand 48 breit");
  assert.equal(seite.leinwand.height, FLUEGEL_PX, "bei Pixeldichte 1 ist die Leinwand 48 hoch");
  assert.equal(seite.fluegel.style.display, "none", "das ruhende Bild .wing ist ausgeblendet");
});

test("Kriterium 11: im ausgelieferten Kartenskript folgt der Balken dem Nutzungswert, beim Start und nach einer Änderung", () => {
  const seite = ausgelieferteKarte();
  assert.equal(seite.balken.eigenschaften["--wert"], "0%", "beim Start ohne Zahl 0 %");
  assert.equal(seite.nutzung.klassen.has("bereit"), false, "beim Start ohne Zahl nicht bereit");
  seite.quelle.aendere("42");
  assert.equal(seite.balken.eigenschaften["--wert"], "42%", "nach der Änderung steht der Balken beim Wert");
  assert.equal(seite.nutzung.klassen.has("bereit"), true, "nach der Änderung bereit");
});

test("Kriterium 11: im ausgelieferten Kartenskript steht nach der Anrufzahl 3 und einem deutschen Werkzeugergebnis der übersetzte Monatssatz", () => {
  const anrufeImMonat = 3;
  const seite = ausgelieferteKarte();
  seite.anrufe.aendere(String(anrufeImMonat));
  seite.werkzeugergebnis({ [SPRACHE_META_KEY]: "de", [BESCHRIFTUNGEN_META_KEY]: { [MONATSZEILE]: "{n} in diesem Monat" } });
  assert.equal(seite.anrufe.text, "3 in diesem Monat", "die Zeile zeigt die deutsche Beschriftung mit der Anrufzahl");
});
