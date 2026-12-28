import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { testuhr } from "../helpers/widget-testuhr.js";
import { ausgelieferteWidgets, kartenSkript } from "./hilfe-7235-widgets.js";

const CALL_ID = "anruf-takt-1";
const FRIST_OHNE_ANTWORT_MS = 15000;
const WIDGET_SKRIPT = kartenSkript((await ausgelieferteWidgets()).call);

function fakeElement() {
  const klickHoerer = [];
  return {
    textContent: "",
    className: "",
    children: [],
    style: {},
    get firstChild() { return this.children[0] ?? null; },
    appendChild(kind) { this.children.push(kind); return kind; },
    removeChild() {},
    setAttribute() {},
    addEventListener(art, hoerer) { if (art === "click") klickHoerer.push(hoerer); },
    click() { for (const hoerer of klickHoerer) hoerer(); },
    animate() {},
    classList: { add() {}, remove() {}, toggle() {} },
  };
}

function buildWidget(uhr = {}) {
  const elements = new Map();
  const aktiv = new Map();
  const gestartet = [];
  const fristen = [];
  let laufnummer = 0;
  const sandbox = {
    document: {
      querySelector: (selector) => {
        if (!elements.has(selector)) elements.set(selector, fakeElement());
        return elements.get(selector);
      },
      querySelectorAll: () => [],
      createElement: fakeElement,
      documentElement: { lang: "" },
    },
    CustomEvent: function CustomEvent(type) { this.type = type; },
    setTimeout: (fn, ms) => fristen.push({ fn, ms }),
    clearTimeout() {},
    setInterval: (fn, ms) => {
      laufnummer += 1;
      aktiv.set(laufnummer, { fn, ms });
      gestartet.push(ms);
      return laufnummer;
    },
    clearInterval: (id) => { aktiv.delete(id); },
    ...uhr,
  };
  const listeners = {};
  const posted = [];
  sandbox.window = sandbox;
  sandbox.parent = { postMessage: (message) => posted.push(message) };
  sandbox.performance = { now: () => 5000 };
  sandbox.requestAnimationFrame = () => 1;
  sandbox.cancelAnimationFrame = () => {};
  sandbox.addEventListener = (type, fn) => { (listeners[type] ??= []).push(fn); };
  sandbox.dispatchEvent = (event) => { for (const fn of listeners[event.type] ?? []) fn(event); };
  vm.createContext(sandbox);
  vm.runInContext(WIDGET_SKRIPT, sandbox);
  const emit = (data) => { for (const fn of listeners.message ?? []) fn({ data }); };
  const push = (felder) => emit({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { call_id: CALL_ID, ...felder } },
  });
  const takt = () => [...aktiv.values()].map((eintrag) => eintrag.ms);
  const tick = () => [...aktiv.values()][0].fn();
  const letzteAnfrage = () => posted[posted.length - 1];
  const antworte = (anfrage, felder) => emit({
    jsonrpc: "2.0",
    id: anfrage.id,
    result: { structuredContent: { call_id: CALL_ID, ...felder } },
  });
  const antworteNurMitText = (anfrage, felder) => emit({
    jsonrpc: "2.0",
    id: anfrage.id,
    result: { content: [{ type: "text", text: JSON.stringify(felder) }] },
  });
  const fehler = (anfrage) => emit({ jsonrpc: "2.0", id: anfrage.id, error: { code: -32000, message: "denied" } });
  const ready = () => { sandbox.__hermesUiReady = true; sandbox.dispatchEvent(new sandbox.CustomEvent("hermes:ui-ready")); };
  const brichAnrufAb = () => sandbox.document.querySelector("[data-cancel]").click();
  const ergebnisAbrufe = () => posted.filter((m) => m.params?.name === "get_call_result").length;
  const ueberschrift = () => sandbox.document.querySelector("[data-hud-phase]").textContent;
  const standAbfragen = () => posted.filter((m) => m.params?.name === "get_call_status");
  return { ueberschrift, standAbfragen, push, takt, tick, ready, gestartet, posted, letzteAnfrage, antworte, antworteNurMitText, fehler, ergebnisAbrufe, brichAnrufAb, fristen };
}

function startedWidget(status) {
  const widget = buildWidget();
  widget.push({ status });
  widget.ready();
  return widget;
}

test("Abfragetakt: bei Verbindung alle 3 s", () => {
  const widget = startedWidget("dialing");
  assert.deepEqual(widget.takt(), [3000]);
});

test("Abfragetakt: bei Live alle 5 s, der 3-s-Takt endet beim Wechsel", () => {
  const widget = startedWidget("dialing");
  widget.tick();
  widget.antworte(widget.letzteAnfrage(), { status: "in_progress" });
  assert.deepEqual(widget.takt(), [5000]);
});

test("Abfragetakt: gleicher Status startet den Takt nicht neu", () => {
  const widget = startedWidget("dialing");
  for (let i = 0; i < 3; i += 1) {
    widget.tick();
    widget.antworte(widget.letzteAnfrage(), { status: "dialing" });
  }
  assert.deepEqual(widget.gestartet, [3000]);
  widget.tick();
  widget.antworte(widget.letzteAnfrage(), { status: "in_progress" });
  widget.tick();
  widget.antworte(widget.letzteAnfrage(), { status: "in_progress" });
  assert.deepEqual(widget.gestartet, [3000, 5000]);
});

test("Abfragetakt: zurueck auf Verbindung ist wieder 3 s", () => {
  const widget = startedWidget("in_progress");
  assert.deepEqual(widget.takt(), [5000]);
  widget.tick();
  widget.antworte(widget.letzteAnfrage(), { status: "dialing" });
  assert.deepEqual(widget.takt(), [3000]);
});

test("Abfragetakt: nach dem Endstatus kein Takt mehr, das Ergebnis wird sofort einmal geholt", () => {
  const widget = startedWidget("in_progress");
  assert.equal(widget.ergebnisAbrufe(), 0);
  widget.tick();
  widget.antworte(widget.letzteAnfrage(), { status: "completed" });
  assert.deepEqual(widget.takt(), []);
  assert.equal(widget.ergebnisAbrufe(), 1);
  assert.equal(widget.letzteAnfrage().params.name, "get_call_result");
  assert.deepEqual({ ...widget.letzteAnfrage().params.arguments }, { call_id: CALL_ID, language: "en" }, "ohne Sprache von place_call fragt die Karte mit en nach");
});

test("Abfragetakt: Endstatus failed beendet den Takt", () => {
  const widget = startedWidget("dialing");
  widget.tick();
  widget.antworte(widget.letzteAnfrage(), { status: "failed" });
  assert.deepEqual(widget.takt(), []);
});

test("Abfragetakt: nach drei Fehlern in Folge wird nicht weitergefragt, auch nicht nach einem spaeten Statuswechsel", () => {
  const widget = startedWidget("dialing");
  for (let i = 0; i < 2; i += 1) {
    widget.tick();
    widget.fehler(widget.letzteAnfrage());
  }
  assert.deepEqual(widget.takt(), [3000]);
  widget.tick();
  widget.fehler(widget.letzteAnfrage());
  assert.deepEqual(widget.takt(), []);
  widget.push({ status: "in_progress" });
  assert.deepEqual(widget.takt(), []);
  assert.deepEqual(widget.gestartet, [3000]);
});

test("Abfragetakt: ein gescheitertes Abbrechen zählt als Fehler, nach zwei weiteren Fehlern fragt die Karte nicht weiter", () => {
  const widget = startedWidget("in_progress");
  widget.brichAnrufAb();
  assert.equal(widget.letzteAnfrage().params.name, "cancel_call", "der Tipp auf „Anruf abbrechen“ schickt das Abbrechen an den Chat");
  widget.fehler(widget.letzteAnfrage());
  for (let i = 0; i < 2; i += 1) {
    widget.tick();
    widget.fehler(widget.letzteAnfrage());
  }
  assert.deepEqual(widget.takt(), []);
});

test("Abfragetakt: Gelingt das Abbrechen nach zwei gescheiterten Abfragen, fragt die Karte auch nach einem weiteren Fehler weiter", () => {
  const widget = startedWidget("in_progress");
  for (let i = 0; i < 2; i += 1) {
    widget.tick();
    widget.fehler(widget.letzteAnfrage());
  }
  widget.brichAnrufAb();
  widget.antworteNurMitText(widget.letzteAnfrage(), { status: "cancelled" });
  widget.tick();
  widget.fehler(widget.letzteAnfrage());
  assert.deepEqual(widget.takt(), [5000], "Abfragetakt in ms nach dem gelungenen Abbrechen und einem weiteren Fehler");
});

test("Abfragetakt: ein Erfolg setzt den Fehlerzaehler zurueck, der Takt bleibt", () => {
  const widget = startedWidget("in_progress");
  for (let i = 0; i < 2; i += 1) {
    widget.tick();
    widget.fehler(widget.letzteAnfrage());
  }
  widget.tick();
  widget.antworte(widget.letzteAnfrage(), { status: "in_progress" });
  for (let i = 0; i < 2; i += 1) {
    widget.tick();
    widget.fehler(widget.letzteAnfrage());
  }
  assert.deepEqual(widget.takt(), [5000]);
});

for (const { name, mitAntwort, danach } of [
  { name: "ohne jede Antwort endet die Abfrage nach 15 s", mitAntwort: false, danach: [] },
  { name: "nach einer Antwort laeuft die Abfrage ueber 15 s hinaus weiter", mitAntwort: true, danach: [3000] },
]) {
  test(`Abfragetakt: ${name}`, () => {
    const widget = buildWidget();
    widget.ready();
    assert.deepEqual(widget.takt(), [3000]);
    if (mitAntwort) widget.push({ status: "dialing" });
    const frist = widget.fristen.filter(({ ms }) => ms === FRIST_OHNE_ANTWORT_MS);
    assert.equal(frist.length, 1, "genau eine Frist von 15 s");
    frist[0].fn();
    assert.deepEqual(widget.takt(), danach);
  });
}

function sekundenDerStandAbfragen(ereignisse, dauerS) {
  const uhr = testuhr();
  const widget = buildWidget(uhr.browser);
  const sekunden = [];
  const beantworteNeue = (sekunde) => {
    for (const anfrage of widget.standAbfragen().slice(sekunden.length)) {
      sekunden.push(sekunde);
      widget.antworte(anfrage, { status: "dialing" });
    }
  };
  for (let sekunde = 0; sekunde <= dauerS; sekunde += 1) {
    if (sekunde > 0) uhr.warte(1);
    beantworteNeue(sekunde);
    for (const ereignis of ereignisse[sekunde] ?? []) ereignis(widget);
    beantworteNeue(sekunde);
  }
  return sekunden;
}

const BEREIT = (widget) => widget.ready();
const ANRUF_GESTARTET = (widget) => widget.push({ status: "dialing" });

for (const { fall, ereignisse, erwartet } of [
  { fall: "Meldet das Chat-Programm den gestarteten Anruf 2 s nach der Bereitschaft, fragt die Karte sofort einmal nach dem echten Stand und dann alle 3 s", ereignisse: { 0: [BEREIT], 2: [ANRUF_GESTARTET] }, erwartet: [2, 5, 8] },
  { fall: "War der gestartete Anruf schon vor der Bereitschaft gemeldet, fragt die Karte bei der Bereitschaft genau einmal und dann alle 3 s", ereignisse: { 0: [ANRUF_GESTARTET], 2: [BEREIT] }, erwartet: [2, 5, 8] },
  { fall: "Meldet das Chat-Programm denselben Anruf ein zweites Mal, kommt keine zusätzliche Abfrage dazu", ereignisse: { 0: [BEREIT], 2: [ANRUF_GESTARTET], 4: [ANRUF_GESTARTET] }, erwartet: [2, 5, 8] },
]) {
  test(`Abfragetakt: ${fall}`, () => {
    assert.deepEqual(sekundenDerStandAbfragen(ereignisse, 9), erwartet, "Sekunden, in denen die Karte get_call_status fragt");
  });
}

for (const { stand, satz } of [
  { stand: "queued", satz: "Hermes is waiting for a free line." },
  { stand: "in_progress", satz: "Hermes is on the call." },
  { stand: "completed", satz: "The call has ended." },
  { stand: "failed", satz: "Nobody picked up." },
]) {
  test(`Ist der Anruf in Wahrheit schon ${stand}, steht „${satz}“ sofort da und nicht erst nach 3 s`, () => {
    const widget = buildWidget();
    widget.ready();
    widget.push({ status: "dialing" });
    for (const anfrage of widget.standAbfragen()) widget.antworte(anfrage, { status: stand });
    assert.equal(widget.ueberschrift(), satz);
  });
}

test("Kommt die Antwort auf eine ältere Abfrage erst nach dem Ende des Anrufs an, bleibt die Karte beim Ende", () => {
  const widget = startedWidget("in_progress");
  widget.tick();
  const [aeltere, juengere] = widget.standAbfragen();
  widget.antworte(juengere, { status: "completed" });
  widget.antworte(aeltere, { status: "in_progress" });
  assert.equal(widget.ueberschrift(), "The call has ended.");
});
