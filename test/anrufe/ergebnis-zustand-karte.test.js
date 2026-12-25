import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import { ergebniszeileDerKarte } from "../helpers/anrufkarte-ergebniszeile.js";
import { schluesselbestandAus } from "../helpers/widget-schluesselbestand.js";
import { kartenSkript } from "../gemeinsam/hilfe-7235-widgets.js";
import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";
import { legacySnapshotPglite } from "../mcp-draht-pfade.js";

const UI_AN = Object.freeze({ MCP_UI_ENABLED: "true" });
const WIDGET_AUS_URI = /^ui:\/\/hermes\/([^/]+)\//;

async function ausgelieferteWidgetsAufPglite() {
  const { inhalte } = await legacySnapshotPglite(UI_AN, { ressourcen: true });
  return Object.fromEntries(
    Object.entries(inhalte).map(([uri, html]) => [WIDGET_AUS_URI.exec(uri)[1], html]),
  );
}

const KARTE = (await ausgelieferteWidgetsAufPglite()).call;
const WIDGET_SCHLUESSEL = schluesselbestandAus(KARTE);
const KARTEN_SKRIPT = kartenSkript(KARTE);
const ZEILE = '[data-row="state"]';
const WERT = "[data-state-display]";

const TEXTE = {
  bestaetigt: {
    en: "Done, confirmed by the other side",
    de: "Erledigt, von der Gegenseite bestätigt",
    fr: "Effectué, confirmé par votre interlocuteur",
  },
  offen: {
    en: "Unconfirmed: nothing was confirmed",
    de: "Unbestätigt: Nichts wurde bestätigt",
    fr: "Non confirmé : rien n'a été confirmé",
  },
  nichtErledigt: { en: "Not done", de: "Nicht erledigt", fr: "Non effectué" },
  menue: {
    en: "Not done: only an automated menu was reached",
    de: "Nicht erledigt: nur eine Menü-Ansage erreicht",
    fr: "Non effectué : seul un menu vocal a été atteint",
  },
  mailbox: {
    en: "Not done: only a voicemail box was reached",
    de: "Nicht erledigt: nur eine Mailbox erreicht",
    fr: "Non effectué : seule une messagerie vocale a été atteinte",
  },
  niemand: {
    en: "Not done: nobody answered",
    de: "Nicht erledigt: niemand hat abgenommen",
    fr: "Non effectué : personne n'a répondu",
  },
  abgelehnt: {
    en: "Not done: the other side declined",
    de: "Nicht erledigt: die Gegenseite hat abgelehnt",
    fr: "Non effectué : votre interlocuteur a refusé",
  },
};

const FAELLE = {
  bestaetigt: { zustand: "done_confirmed", grund: null, text: TEXTE.bestaetigt },
  offen: { zustand: "unconfirmed", grund: null, text: TEXTE.offen },
  menue: { zustand: "not_done", grund: "menu-only", text: TEXTE.menue },
  mailbox: { zustand: "not_done", grund: "mailbox", text: TEXTE.mailbox },
  niemand: { zustand: "not_done", grund: "no-answer", text: TEXTE.niemand },
  abgelehnt: { zustand: "not_done", grund: "declined", text: TEXTE.abgelehnt },
  fremderGrund: { zustand: "not_done", grund: "neu", text: TEXTE.nichtErledigt },
  fehlschlagOhneAnnahme: { anruf: "failed", zustand: "not_done", grund: "no-answer", text: TEXTE.nichtErledigt },
  fehlschlagImMenue: { anruf: "failed", zustand: "not_done", grund: "menu-only", text: TEXTE.menue },
};

class Knoten {
  attribute = new Map();
  textContent = "";
  className = "";
  style = {};
  setAttribute(name, wert) {
    this.attribute.set(name, String(wert));
  }
  getAttribute(name) {
    return this.attribute.get(name) ?? null;
  }
  removeAttribute(name) {
    this.attribute.delete(name);
  }
  appendChild() {}
  removeChild() {}
  addEventListener() {}
}

function oeffneKarte(sprache, anruf) {
  const knoten = new Map();
  const hole = (wahl) => knoten.get(wahl) ?? knoten.set(wahl, new Knoten()).get(wahl);
  const empfaenger = [];
  const nichts = () => 1;
  const fenster = { __hermesUiReady: true, parent: { postMessage: nichts } };
  Object.assign(fenster, { window: fenster, setInterval: nichts, setTimeout: nichts, clearInterval: nichts, clearTimeout: nichts });
  fenster.addEventListener = (art, fn) => art === "message" && empfaenger.push(fn);
  fenster.dispatchEvent = nichts;
  fenster.CustomEvent = class {};
  fenster.document = {
    documentElement: { lang: "" },
    readyState: "complete",
    body: new Knoten(),
    querySelector: hole,
    querySelectorAll: () => [...knoten.values()].filter((el) => el.getAttribute("data-i18n") !== null),
    createElement: () => new Knoten(),
    addEventListener: nichts,
  };
  vm.createContext(fenster);
  vm.runInContext(KARTEN_SKRIPT, fenster);
  const schiebe = (structuredContent) => {
    const params = { structuredContent: { call_id: "c1", ...structuredContent }, _meta: anrufMeta(sprache) };
    empfaenger.forEach((fn) => fn({ data: { method: "ui/notifications/tool-result", params } }));
  };
  schiebe({ status: anruf, duration_s: 5, last_transcript_lines: [], failure_reason: null });
  return {
    ergebnis: (daten) => schiebe({ result_summary: "Kurz.", objective_achieved: true, next_step: null, ...daten }),
    sichtbar: () => hole(ZEILE).style.display,
    text: () => hole(WERT).textContent,
    merkmal: () => hole(WERT).getAttribute("data-state"),
  };
}

for (const sprache of ["en", "de", "fr"]) {
  for (const [name, fall] of Object.entries(FAELLE)) {
    test(`Anrufkarte 4059 ${sprache}: ${name} zeigt Zustand und Grund`, () => {
      const karte = oeffneKarte(sprache, fall.anruf ?? "completed");
      karte.ergebnis({ result_state: fall.zustand, result_reason: fall.grund });
      assert.equal(karte.sichtbar(), "");
      assert.equal(karte.text(), fall.text[sprache]);
      assert.equal(karte.merkmal(), fall.zustand);
    });
  }
}

test("Anrufkarte 4059: waehrend die Auswertung aussteht, steht dort nicht unbestaetigt", () => {
  const karte = oeffneKarte("de", "completed");
  karte.ergebnis({ result_summary: "Kurz.", result_state: "done_confirmed", result_reason: null });
  karte.ergebnis({ result_summary: null, result_pending: true, objective_achieved: "unclear", result_state: "unconfirmed", result_reason: null });
  assert.equal(karte.sichtbar(), "none", "bei result_pending zeigt die Karte nicht unbestaetigt");
});

test("Anrufkarte 4059: ein feststehendes nicht erledigt erscheint auch vor der Auswertung", () => {
  const karte = oeffneKarte("de", "completed");
  karte.ergebnis({ result_summary: null, result_pending: true, objective_achieved: "unclear", result_state: "not_done", result_reason: "menu-only" });
  assert.equal(karte.sichtbar(), "");
  assert.equal(karte.text(), TEXTE.menue.de);
});

test("Anrufkarte 4059: ein unbekannter Zustand bleibt verborgen", () => {
  const karte = oeffneKarte("de", "completed");
  karte.ergebnis({ result_state: "neu", result_reason: null });
  assert.equal(karte.sichtbar(), "none");
  assert.equal(karte.merkmal(), null);
});

test("Anrufkarte 4059: eine Antwort ohne Zustand laesst den gezeigten Zustand stehen", () => {
  const karte = oeffneKarte("de", "completed");
  karte.ergebnis({ result_state: "done_confirmed", result_reason: null });
  karte.ergebnis({});
  assert.equal(karte.sichtbar(), "");
  assert.equal(karte.text(), TEXTE.bestaetigt.de);
});

const regel = (zustand) => new RegExp(`\\.zustand\\[data-state="${zustand}"\\]\\{([^}]*)\\}`).exec(KARTE)?.[1];

test("Anrufkarte 4059: die Zeile beginnt verborgen, ist beschriftet und unbestaetigt sieht anders aus als bestaetigt", () => {
  assert.match(
    KARTE,
    /data-row="state" style="display:none">\s*<span data-i18n="Status">Status<\/span><span class="zustand" data-state-display><\/span>/,
  );
  assert.ok(WIDGET_SCHLUESSEL.includes("Status"));
  assert.match(regel("done_confirmed") ?? "", /background:var\(--fg\);color:var\(--bg\)/);
  assert.match(regel("unconfirmed") ?? "", /border-style:dashed/);
  assert.doesNotMatch(regel("unconfirmed") ?? "", /background/);
});

const ZUSAMMENFASSUNG = "Resumen.";
const GRUENDE_MIT_SATZ = ["menu-only", "mailbox", "declined", "content-guardrail", "provider-error"];

const ergebniszeileBei = (grund) =>
  ergebniszeileDerKarte(KARTE, {
    ergebnis: { result_summary: ZUSAMMENFASSUNG, objective_achieved: false, result_pending: false, result_state: "not_done", result_reason: grund, appointment: null },
  }).text;

for (const grund of GRUENDE_MIT_SATZ) {
  test(`Anrufkarte: endet der Anruf mit ${grund}, steht hinter der Zusammenfassung ein eigener Satz zum Grund`, () => {
    const zeile = ergebniszeileBei(grund);
    assert.ok(zeile.startsWith(`${ZUSAMMENFASSUNG} `) && zeile.trim() !== ZUSAMMENFASSUNG, `hinter der Zusammenfassung fehlt der Satz zu ${grund}: ${zeile}`);
    const gleiche = GRUENDE_MIT_SATZ.filter((anderer) => anderer !== grund && ergebniszeileBei(anderer) === zeile);
    assert.deepEqual(gleiche, [], `${grund} hat denselben Satz wie ein anderer Grund: ${zeile}`);
  });
}

test("Anrufkarte: bei einem unbekannten Grund steht nur die Zusammenfassung", () => {
  assert.equal(ergebniszeileBei("neuer-grund"), ZUSAMMENFASSUNG);
});
