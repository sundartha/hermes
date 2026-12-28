import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";
import { kartenKnoten, zeilenIm } from "../helpers/anrufkarte-ergebniszeile.js";
import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";

const METHOD_TOOL_RESULT = "ui/notifications/tool-result";
const WIDGETS = await ausgelieferteWidgets();
const SKRIPT_CALL = kartenSkript(WIDGETS.call);
const NACHLADE_ABSTAND_MS = 3000;
const VIELE_NACHFRAGEN = 10;
const FEHLER_GRENZE = 3;
const HINWEIS = {
  warten: { de: "Wird ausgewertet", en: "Result being evaluated", fr: "Évaluation en cours" },
  stehen: { de: "Nicht mehr aktualisiert", en: "No longer updating", fr: "Plus de mise à jour" },
};

function widgetImBrowser(sprache, status) {
  const elemente = new Map();
  const hole = (selektor) => {
    if (!elemente.has(selektor)) elemente.set(selektor, kartenKnoten());
    return elemente.get(selektor);
  };
  const hoerer = [];
  const gesendet = [];
  const zeitgeber = [];
  const intervalle = [];
  const gestoppt = [];
  const sandbox = {
    __hermesUiReady: true,
    parent: { postMessage: (nachricht) => gesendet.push(nachricht) },
    setInterval: (fn) => {
      intervalle.push(fn);
      return intervalle.length;
    },
    clearInterval: (kennung) => gestoppt.push(kennung),
    setTimeout: (fn, ms) => zeitgeber.push({ fn, ms }),
    clearTimeout() {},
  };
  sandbox.window = sandbox;
  sandbox.document = {
    documentElement: { lang: "" },
    readyState: "complete",
    body: kartenKnoten(),
    querySelector: hole,
    querySelectorAll: () => [...elemente.values()].filter((el) => el.getAttribute("data-i18n") !== null),
    createElement: kartenKnoten,
    addEventListener() {},
  };
  sandbox.addEventListener = (art, h) => {
    if (art === "message") hoerer.push(h);
  };
  sandbox.CustomEvent = function CustomEvent(art) {
    this.type = art;
  };
  sandbox.dispatchEvent = () => {};
  vm.createContext(sandbox);
  hole('[data-mcp="call_id"]').textContent = "call_1";
  vm.runInContext(SKRIPT_CALL, sandbox);
  const sende = (daten) => hoerer.forEach((h) => h({ data: daten }));
  sende({
    method: METHOD_TOOL_RESULT,
    params: {
      _meta: anrufMeta(sprache),
      structuredContent: { call_id: "call_1", status, duration_s: 5, last_transcript_lines: [], failure_reason: null },
    },
  });
  const grundstand = gestoppt.length;
  const abrufe = (name) => gesendet.filter((n) => n.params?.name === name);
  const letzte = (name) => abrufe(name).at(-1);
  return {
    gestoppt: () => gestoppt.length > grundstand,
    abrufe,
    fehler: () => {
      intervalle.at(-1)();
      sende({ id: letzte("get_call_status").id, error: { code: -32000, message: "kaputt" } });
    },
    erfolg: () => {
      intervalle.at(-1)();
      const daten = { call_id: "call_1", status, duration_s: 6, last_transcript_lines: [], failure_reason: null };
      sende({ id: letzte("get_call_status").id, result: { structuredContent: daten } });
    },
    frageStand: () => {
      intervalle.at(-1)();
      return abrufe("get_call_status").length - 1;
    },
    beantworteStand: (abfrage, stand) => {
      const daten = { call_id: "call_1", duration_s: 6, last_transcript_lines: [], failure_reason: null, status: stand };
      sende({ id: abrufe("get_call_status")[abfrage].id, result: { structuredContent: daten } });
    },
    ergebnisFehler: () => sende({ id: letzte("get_call_result").id, error: { code: -32000, message: "kaputt" } }),
    beantworte: (daten) => {
      sende({ id: letzte("get_call_result").id, result: { structuredContent: { call_id: "call_1", outcome: null, next_step: null, ...daten } } });
    },
    schiebe: (daten) => sende({ method: METHOD_TOOL_RESULT, params: { structuredContent: { call_id: "call_1", ...daten } } }),
    laufeAb: () => zeitgeber.filter((z) => z.ms === NACHLADE_ABSTAND_MS).at(-1).fn(),
    uhren: () => zeitgeber.filter((z) => z.ms === NACHLADE_ABSTAND_MS).length,
    fach: () => zeilenIm(hole("[data-fach]")),
  };
}

test("Nachladen: weniger als drei Fehlerantworten in Folge, dann Erfolg - Polling laeuft, Zaehler beginnt bei 0", () => {
  const widget = widgetImBrowser("de", "in_progress");
  for (let i = 0; i < FEHLER_GRENZE - 1; i += 1) widget.fehler();
  widget.erfolg();
  for (let i = 0; i < FEHLER_GRENZE - 1; i += 1) widget.fehler();
  assert.equal(widget.gestoppt(), false);
  assert.ok(!widget.fach().includes(HINWEIS.stehen.de), `im Fach steht ${JSON.stringify(widget.fach())}`);
});

for (const sprache of Object.keys(HINWEIS.stehen)) {
  test(`Nachladen ${sprache}: drei Fehlerantworten in Folge stoppen das Polling und die Karte zeigt es`, () => {
    const widget = widgetImBrowser(sprache, "in_progress");
    for (let i = 0; i < FEHLER_GRENZE - 1; i += 1) widget.fehler();
    assert.equal(widget.gestoppt(), false);
    widget.fehler();
    assert.equal(widget.gestoppt(), true);
    assert.deepEqual(widget.fach(), [HINWEIS.stehen[sprache]]);
  });
}

test("Nachladen: ein abgeschlossener Anruf mit echtem Ergebnis behaelt es auch nach drei Fehlerantworten", () => {
  const widget = widgetImBrowser("de", "completed");
  widget.beantworte({ result_summary: "Termin gebucht." });
  for (let i = 0; i < FEHLER_GRENZE; i += 1) widget.fehler();
  assert.deepEqual(widget.fach(), ["Termin gebucht."]);
});

test("Platzhalter: ein abgeschlossener Anruf mit result_pending wird nachgeladen", () => {
  const widget = widgetImBrowser("de", "completed");
  widget.beantworte({ result_summary: null, result_pending: true });
  assert.deepEqual(widget.fach(), [HINWEIS.warten.de], "bei result_pending zeigt die Karte den Hinweis");
  assert.equal(widget.uhren(), 1);
});

for (const text of [null, "Zwischenstand: Rueckfrage laeuft"]) {
  test(`Platzhalter: result_pending mit ${JSON.stringify(text)} bei gescheitertem Anruf wird auch nach zehn Nachfragen weiter nachgeladen`, () => {
    const widget = widgetImBrowser("de", "failed");
    widget.beantworte({ result_summary: text, result_pending: true });
    assert.deepEqual(widget.fach(), [HINWEIS.warten.de]);
    for (let i = 0; i < VIELE_NACHFRAGEN; i += 1) {
      widget.laufeAb();
      widget.beantworte({ result_summary: text, result_pending: true });
    }
    assert.equal(widget.uhren(), VIELE_NACHFRAGEN + 1);
    assert.deepEqual(widget.fach(), [HINWEIS.warten.de]);
  });
}

for (const status of ["completed", "failed"]) {
  test(`Platzhalter: result_pending false ist bei Status ${status} das endgueltige Ergebnis, ohne Wartetext und ohne Nachfrage`, () => {
    const widget = widgetImBrowser("de", status);
    widget.beantworte({ result_summary: "Die Gegenseite war unentschlossen.", result_pending: false, objective_achieved: "unclear" });
    assert.deepEqual(widget.fach(), ["Die Gegenseite war unentschlossen."]);
    assert.equal(widget.uhren(), 0);
  });
}

const PLATZHALTER = { result_summary: null, result_pending: true };

function beantworteWartend(widget) {
  widget.beantworte(PLATZHALTER);
  assert.equal(widget.uhren(), 1, "bei result_pending plant die Karte den naechsten Abruf");
}

test("Nachladen: Fehlerantwort auf das Ergebnis bei abgeschlossenem Anruf plant den naechsten Abruf nach 3000 ms", () => {
  const widget = widgetImBrowser("de", "completed");
  beantworteWartend(widget);
  widget.laufeAb();
  widget.ergebnisFehler();
  assert.equal(widget.uhren(), 2);
  assert.deepEqual(widget.fach(), [HINWEIS.warten.de]);
});

for (const sprache of Object.keys(HINWEIS.stehen)) {
  test(`Nachladen ${sprache}: drei Fehlerantworten in Folge auf das Ergebnis zeigen Nicht mehr aktualisiert bei abgeschlossenem Anruf`, () => {
    const widget = widgetImBrowser(sprache, "completed");
    beantworteWartend(widget);
    for (let i = 0; i < FEHLER_GRENZE; i += 1) {
      assert.deepEqual(widget.fach(), [HINWEIS.warten[sprache]]);
      widget.laufeAb();
      widget.ergebnisFehler();
    }
    assert.equal(widget.uhren(), FEHLER_GRENZE, "nach der dritten Fehlerantwort ist kein Abruf mehr geplant");
    assert.deepEqual(widget.fach(), [HINWEIS.stehen[sprache]]);
  });
}

test("Nachladen: ein Platzhalter nach zwei Fehlerantworten setzt den Zaehler zurueck, zwei weitere Fehler beenden die Nachfrage nicht", () => {
  const widget = widgetImBrowser("de", "completed");
  beantworteWartend(widget);
  const zweiFehler = () => {
    for (let i = 0; i < FEHLER_GRENZE - 1; i += 1) {
      widget.laufeAb();
      widget.ergebnisFehler();
    }
  };
  zweiFehler();
  widget.laufeAb();
  widget.beantworte(PLATZHALTER);
  zweiFehler();
  assert.deepEqual(widget.fach(), [HINWEIS.warten.de]);
  widget.laufeAb();
  widget.beantworte({ result_summary: "Termin gebucht." });
  assert.deepEqual(widget.fach(), ["Termin gebucht."]);
});

test("Nachladen: ein Ergebnis nach einem Fehlversuch ersetzt den Platzhalter", () => {
  const widget = widgetImBrowser("de", "completed");
  beantworteWartend(widget);
  widget.laufeAb();
  widget.ergebnisFehler();
  widget.laufeAb();
  widget.beantworte({ result_summary: "Termin gebucht." });
  assert.deepEqual(widget.fach(), ["Termin gebucht."]);
  assert.equal(widget.uhren(), 2);
});

test("Nachladen: Statusfehler bei abgeschlossenem Anruf mit Platzhalter zeigen Nicht mehr aktualisiert", () => {
  const widget = widgetImBrowser("de", "completed");
  beantworteWartend(widget);
  for (let i = 0; i < FEHLER_GRENZE; i += 1) widget.fehler();
  assert.deepEqual(widget.fach(), [HINWEIS.stehen.de]);
});

test("Erster Abruf: Fehlerantwort ohne Platzhalter plant bei abgeschlossenem Anruf den naechsten Abruf nach 3000 ms", () => {
  const widget = widgetImBrowser("de", "completed");
  widget.ergebnisFehler();
  assert.equal(widget.uhren(), 1);
});

for (const sprache of Object.keys(HINWEIS.stehen)) {
  test(`Erster Abruf ${sprache}: drei Fehlerantworten in Folge zeigen Nicht mehr aktualisiert`, () => {
    const widget = widgetImBrowser(sprache, "completed");
    widget.ergebnisFehler();
    widget.laufeAb();
    widget.ergebnisFehler();
    assert.equal(widget.uhren(), FEHLER_GRENZE - 1);
    assert.ok(!widget.fach().includes(HINWEIS.stehen[sprache]), `im Fach steht ${JSON.stringify(widget.fach())}`);
    widget.laufeAb();
    widget.ergebnisFehler();
    assert.equal(widget.uhren(), FEHLER_GRENZE - 1);
    assert.deepEqual(widget.fach(), [HINWEIS.stehen[sprache]]);
  });
}

test("Erster Abruf: ein Ergebnis bei der Wiederholung wird angezeigt und plant nichts mehr", () => {
  const widget = widgetImBrowser("de", "completed");
  widget.ergebnisFehler();
  widget.laufeAb();
  widget.beantworte({ result_summary: "Termin gebucht." });
  assert.deepEqual(widget.fach(), ["Termin gebucht."]);
  assert.equal(widget.uhren(), 1);
  widget.ergebnisFehler();
  assert.equal(widget.uhren(), 1);
  assert.deepEqual(widget.fach(), ["Termin gebucht."]);
});

test("Verspätete Antwort: Nach drei gescheiterten Ergebnisabrufen bleibt „Nicht mehr aktualisiert“ stehen, auch wenn eine alte Statusabfrage noch das Ende meldet", () => {
  const widget = widgetImBrowser("de", "in_progress");
  const alte = widget.frageStand();
  const neue = widget.frageStand();
  widget.beantworteStand(neue, "completed");
  beantworteWartend(widget);
  for (let i = 0; i < FEHLER_GRENZE; i += 1) {
    widget.laufeAb();
    widget.ergebnisFehler();
  }
  widget.beantworteStand(alte, "completed");
  assert.deepEqual(widget.fach(), [HINWEIS.stehen.de]);
});

test("Verspätete Antwort: Meldet eine alte Statusabfrage nach dem Stopp im Gespräch noch das Ende, holt die Karte das Ergebnis und zeigt es", () => {
  const widget = widgetImBrowser("de", "in_progress");
  const alte = widget.frageStand();
  for (let i = 0; i < FEHLER_GRENZE; i += 1) widget.fehler();
  assert.deepEqual(widget.fach(), [HINWEIS.stehen.de]);
  widget.beantworteStand(alte, "completed");
  widget.beantworte({ result_summary: "Termin gebucht." });
  assert.deepEqual(widget.fach(), ["Termin gebucht."]);
});

test("Verspätete Antwort: Meldet eine alte Statusabfrage nach dem Stopp nur das laufende Gespräch, bleibt „Nicht mehr aktualisiert“ stehen", () => {
  const widget = widgetImBrowser("de", "in_progress");
  const alte = widget.frageStand();
  for (let i = 0; i < FEHLER_GRENZE; i += 1) widget.fehler();
  widget.beantworteStand(alte, "in_progress");
  assert.deepEqual(widget.fach(), [HINWEIS.stehen.de]);
});

test("Nachladen: Ein fertiges Ergebnis, das der Chat nach dem Stopp noch schickt, ersetzt „Nicht mehr aktualisiert“", () => {
  const widget = widgetImBrowser("de", "completed");
  for (let i = 0; i < FEHLER_GRENZE; i += 1) widget.fehler();
  assert.deepEqual(widget.fach(), [HINWEIS.stehen.de]);
  widget.schiebe({ result_summary: "Termin gebucht.", result_pending: false });
  assert.deepEqual(widget.fach(), ["Termin gebucht."]);
});
