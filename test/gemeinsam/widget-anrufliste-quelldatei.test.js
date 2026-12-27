import assert from "node:assert/strict";
import { test } from "node:test";

const anrufliste = await import("../../src/ui/widgets/calls/anrufliste.ts").catch(() => ({}));

const ERGEBNIS = "ui/notifications/tool-result";
const ZEIT_FORMAT = { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" };
const START_ISO = "2026-12-10T13:30:00.000Z";

function anruflisteStarten(fenster) {
  assert.equal(typeof anrufliste.anruflisteStarten, "function", "src/ui/widgets/calls/anrufliste.ts stellt anruflisteStarten(fenster) bereit");
  anrufliste.anruflisteStarten(fenster);
}

function element(protokoll, startattribute = {}, starttext = "") {
  const attribute = { ...startattribute };
  let text = starttext;
  const kinder = [];
  const klassen = new Set();
  const knoten = {
    className: "",
    style: {},
    classList: { add: (name) => klassen.add(name) },
    klassen,
    get children() {
      return kinder;
    },
    get firstChild() {
      return kinder[0] ?? null;
    },
    get textContent() {
      return text;
    },
    set textContent(wert) {
      text = wert;
    },
    set innerHTML(wert) {
      protokoll.push(wert);
    },
    getAttribute: (name) => attribute[name] ?? null,
    setAttribute: (name, wert) => {
      attribute[name] = wert;
    },
    appendChild: (kind) => kinder.push(kind),
    insertBefore: (kind, vor) => kinder.splice(Math.max(kinder.indexOf(vor), 0), 0, kind),
    querySelector(auswahl) {
      if (auswahl === ".kreis") return kinder.find((kind) => kind.className.split(" ").includes("kreis")) ?? null;
      return kinder.find((kind) => auswahl === `[data-field="${String(kind.getAttribute("data-field"))}"]`) ?? null;
    },
  };
  return knoten;
}

function seite({ lang = "en", ohneListe = false } = {}) {
  const innerHtml = [];
  const beobachter = [];
  const hoerer = [];
  const liste = element(innerHtml);
  const kopf = { vor: element(innerHtml), zahl: element(innerHtml), nach: element(innerHtml) };
  const documentElement = { lang };
  const knoten = {
    '[data-mcp="calls"]': ohneListe ? null : liste,
    '[data-kopf="vor"]': kopf.vor,
    '[data-kopf="zahl"]': kopf.zahl,
    '[data-kopf="nach"]': kopf.nach,
  };
  const fenster = {
    document: { documentElement, querySelector: (auswahl) => knoten[auswahl] ?? null, createElement: () => element(innerHtml) },
    MutationObserver: class {
      constructor(rueckruf) {
        this.rueckruf = rueckruf;
      }
      observe(ziel, optionen) {
        beobachter.push({ ziel, optionen, rueckruf: this.rueckruf });
      }
    },
    addEventListener: (art, fn) => hoerer.push({ art, fn }),
    HermesI18n: { uebersetze: (schluessel) => schluessel },
  };
  anruflisteStarten(fenster);
  const zeilenNeu = (zeilen) => {
    for (const zeile of zeilen) liste.appendChild(zeile);
    beobachter.find((eintrag) => eintrag.ziel === liste).rueckruf();
  };
  const spracheNeu = (neu) => {
    documentElement.lang = neu;
    beobachter.find((eintrag) => eintrag.ziel === documentElement).rueckruf();
  };
  const melde = (daten) => {
    for (const { art, fn } of hoerer) if (art === "message") fn({ data: daten });
  };
  return { fenster, liste, kopf, documentElement, beobachter, hoerer, innerHtml, zeilenNeu, spracheNeu, melde };
}

function zeile(s, { name = "+4930111", start = START_ISO, ohne = null } = {}) {
  const neu = element(s.innerHtml);
  const felder = [
    ["direction", "Inbound", "Inbound"],
    ["counterparty", name, null],
    ["status", "Completed", "Completed"],
    ["startedAt", start, null],
    ["result_summary", "", null],
  ];
  for (const [feld, text, schluessel] of felder) {
    if (feld === ohne) continue;
    neu.appendChild(element(s.innerHtml, { "data-field": feld, ...(schluessel ? { "data-i18n": schluessel } : {}) }, text));
  }
  return neu;
}

const startzeit = (z) => z.querySelector('[data-field="startedAt"]');
const erwarteteZeit = (sprache, iso = START_ISO) => new Date(iso).toLocaleString(sprache, ZEIT_FORMAT);

test("Anrufliste aus Quelldatei: die Startzeit steht in der Hauptsprache der Seite, die ISO-Zeit bleibt in data-iso", () => {
  const s = seite({ lang: "de" });
  const neu = zeile(s);
  s.zeilenNeu([neu]);
  assert.equal(startzeit(neu).textContent, erwarteteZeit("de"), "die Startzeit ist auf Deutsch mit Wochentag, Tag, Monat, Stunde und Minute geschrieben");
  assert.equal(startzeit(neu).getAttribute("data-iso"), START_ISO, "die ISO-Zeit bleibt in data-iso stehen");
});

test("Anrufliste aus Quelldatei: ein Sprachwechsel schreibt die Zeiten neu, aus data-iso", () => {
  const s = seite({ lang: "de" });
  const neu = zeile(s);
  s.zeilenNeu([neu]);
  s.spracheNeu("fr");
  assert.equal(startzeit(neu).textContent, erwarteteZeit("fr"), "nach dem Wechsel auf fr steht die Zeit auf Französisch");
  assert.equal(startzeit(neu).getAttribute("data-iso"), START_ISO);
});

test("Anrufliste aus Quelldatei: ein ungültiger Zeitwert bleibt als Text stehen", () => {
  const s = seite({ lang: "de" });
  const neu = zeile(s, { start: "gestern" });
  s.zeilenNeu([neu]);
  assert.equal(startzeit(neu).textContent, "gestern", "ein ungültiger Wert bleibt unverändert");
});

test("Anrufliste aus Quelldatei: mit lang de_DE und DE-de steht die Startzeit wie mit de", () => {
  for (const lang of ["de_DE", "DE-de"]) {
    const s = seite({ lang });
    const neu = zeile(s);
    assert.doesNotThrow(() => s.zeilenNeu([neu]), `${lang}: das Schreiben der Zeit wirft nicht`);
    assert.equal(startzeit(neu).textContent, erwarteteZeit("de"), `${lang}: die Hauptsprache ist de`);
  }
});

test("Anrufliste aus Quelldatei: Texte aus dem Ergebnis landen nur als Text, nie über innerHTML", () => {
  const s = seite();
  const neu = zeile(s, { name: "<img src=x onerror=alert(1)>" });
  s.zeilenNeu([neu]);
  s.melde({ method: ERGEBNIS, params: { structuredContent: { calls: [{}, {}] } } });
  s.melde({ method: ERGEBNIS, params: { structuredContent: { calls: [] } } });
  s.spracheNeu("fr");
  assert.deepEqual(s.innerHtml, [], "kein Knoten bekommt innerHTML gesetzt");
  assert.equal(neu.querySelector('[data-field="counterparty"]').textContent, "<img src=x onerror=alert(1)>", "der Name bleibt Text");
  assert.equal(neu.children.length, 6, "aus dem Namen entsteht kein Element, nur der Kreis kommt dazu");
});

test("Anrufliste aus Quelldatei: nach einem Ergebnis mit zwei Anrufen tragen beide festen Teile der Überschrift ihren Übersetzungsschlüssel", () => {
  const s = seite();
  s.melde({ method: ERGEBNIS, params: { structuredContent: { calls: [{}, {}] } } });
  const { vor, zahl, nach } = s.kopf;
  assert.equal(`${vor.textContent} ${zahl.textContent} ${nach.textContent}`, "Hermes handled 2 calls recently.", "die Überschrift nennt die zwei Anrufe");
  assert.equal(vor.getAttribute("data-i18n"), "Hermes handled", "der Teil vor der Zahl trägt seinen Schlüssel in data-i18n");
  assert.equal(nach.getAttribute("data-i18n"), "recently.", "der Teil nach der Zahl trägt seinen Schlüssel in data-i18n");
});

test("Anrufliste aus Quelldatei: fehlt die Liste [data-mcp=\"calls\"], wirft der Start nicht und richtet nichts ein", () => {
  let s;
  assert.doesNotThrow(() => {
    s = seite({ ohneListe: true });
  }, "ohne Liste wirft anruflisteStarten nicht");
  assert.deepEqual(s.beobachter, [], "ohne Liste wird nichts beobachtet");
  assert.deepEqual(s.hoerer, [], "ohne Liste wird kein Hörer angemeldet");
});

test("Anrufliste aus Quelldatei: einer Zeile ohne Richtungszelle fehlt nur der Kreis, die anderen Zeilen bekommen ihren", () => {
  const s = seite();
  const ohneRichtung = zeile(s, { ohne: "direction" });
  const vollstaendig = zeile(s);
  assert.doesNotThrow(() => s.zeilenNeu([ohneRichtung, vollstaendig]), "eine unvollständige Zeile wirft nicht");
  assert.equal(ohneRichtung.querySelector(".kreis"), null, "die unvollständige Zeile bekommt keinen Kreis");
  assert.equal(vollstaendig.querySelector(".kreis")?.className, "kreis ein", "die vollständige Zeile bekommt ihren Kreis");
});
