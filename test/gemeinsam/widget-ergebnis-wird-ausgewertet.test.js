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

const FRUEHERER_WARTETEXT_EN = "(No summary available yet - wait about 5 seconds and call again if needed.)";
const HINWEIS = { de: "Wird ausgewertet", en: "Result being evaluated", fr: "Évaluation en cours" };

function widgetImBrowser(sprache, status, meta = anrufMeta(sprache)) {
  const elemente = new Map();
  const hole = (selektor) => {
    if (!elemente.has(selektor)) elemente.set(selektor, kartenKnoten());
    return elemente.get(selektor);
  };
  const hoerer = [];
  const gesendet = [];
  const zeitgeber = [];
  const sandbox = {
    __hermesUiReady: true,
    parent: { postMessage: (nachricht) => gesendet.push(nachricht) },
    setInterval: () => 1,
    clearInterval() {},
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
  vm.runInContext(SKRIPT_CALL, sandbox);
  hole('[data-mcp="call_id"]').textContent = "call_1";
  const sende = (daten) => hoerer.forEach((h) => h({ data: daten }));
  sende({
    method: METHOD_TOOL_RESULT,
    params: {
      _meta: meta,
      structuredContent: { call_id: "call_1", status, duration_s: 5, last_transcript_lines: [], failure_reason: null },
    },
  });
  const abrufe = () => gesendet.filter((n) => n.params?.name === "get_call_result");
  const nachladeUhren = () => zeitgeber.filter((z) => z.ms === NACHLADE_ABSTAND_MS);
  return {
    abrufe,
    nachladeUhren,
    beantworte: (daten) => {
      const offen = abrufe().at(-1);
      sende({ id: offen.id, result: { structuredContent: { call_id: "call_1", outcome: null, next_step: null, ...daten } } });
    },
    schiebe: (daten) => sende({ method: METHOD_TOOL_RESULT, params: { structuredContent: { call_id: "call_1", ...daten } } }),
    laufeAb: () => nachladeUhren().at(-1).fn(),
    fach: () => zeilenIm(hole("[data-fach]")),
  };
}

const unklar = () => ({ result_summary: null, result_pending: true });

for (const sprache of Object.keys(HINWEIS)) {
  test(`Wird ausgewertet ${sprache}: Hinweis bei result_pending, dann das echte Ergebnis ohne Hinweis`, () => {
    const widget = widgetImBrowser(sprache, "completed");
    widget.beantworte(unklar());
    assert.deepEqual(widget.fach(), [HINWEIS[sprache]], `bei result_pending zeigt die Karte den Hinweis aus hermes/labels in ${sprache}`);
    widget.laufeAb();
    widget.beantworte({ result_summary: "Termin gebucht." });
    assert.deepEqual(widget.fach(), ["Termin gebucht."]);
  });
}

test("Wird ausgewertet: ohne mitgelieferte Beschriftungen zeigt die Karte den Hinweis auf Englisch", () => {
  const widget = widgetImBrowser("de", "completed", { "hermes/locale": "de", "hermes/content_locale": "de" });
  widget.beantworte(unklar());
  assert.deepEqual(widget.fach(), ["Result being evaluated"]);
});

test("Wird ausgewertet: auch nach zehn Wiederholungen bleibt der Hinweis und die Karte fragt weiter", () => {
  const widget = widgetImBrowser("de", "completed");
  widget.beantworte(unklar());
  assert.deepEqual(widget.fach(), [HINWEIS.de], "bei result_pending zeigt die Karte den Hinweis und laedt nach");
  for (let i = 0; i < VIELE_NACHFRAGEN; i += 1) {
    widget.laufeAb();
    widget.beantworte(unklar());
  }
  assert.equal(widget.abrufe().length, 1 + VIELE_NACHFRAGEN);
  assert.deepEqual(widget.fach(), [HINWEIS.de]);
});

test("Wird ausgewertet: ohne abgeschlossenen Anruf steht der Hinweis nicht da", () => {
  const widget = widgetImBrowser("de", "in_progress");
  widget.schiebe(unklar());
  assert.deepEqual(widget.fach(), []);
});

test("Wird ausgewertet: ein ausgewertetes Ergebnis mit dem frueheren Wartetext als Zusammenfassung zeigt genau diesen Text", () => {
  const widget = widgetImBrowser("de", "completed");
  widget.beantworte({ result_summary: FRUEHERER_WARTETEXT_EN, result_pending: false });
  assert.deepEqual(widget.fach(), [FRUEHERER_WARTETEXT_EN], "ohne result_pending zeigt die Karte die Zusammenfassung wörtlich, es gibt keinen Textvergleich");
  assert.equal(widget.abrufe().length, 1, "ohne result_pending wird nicht nachgeladen");
  assert.equal(widget.nachladeUhren().length, 0, "ohne result_pending ist kein weiterer Abruf geplant");
});

test("Wird ausgewertet: eine Antwort ohne Ergebnistext laesst den gezeigten Text stehen", () => {
  const widget = widgetImBrowser("de", "completed");
  widget.beantworte({ result_summary: "Termin gebucht." });
  widget.beantworte({ next_step: "Rueckruf morgen" });
  assert.deepEqual(widget.fach(), ["Termin gebucht."]);
});
