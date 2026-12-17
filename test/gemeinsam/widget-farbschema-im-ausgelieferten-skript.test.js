import assert from "node:assert/strict";
import { before, test } from "node:test";
import vm from "node:vm";

import { ausgelieferteWidgets, skriptbloecke } from "./hilfe-7235-widgets.js";

const INIT_ID = 1;
const HOST_CONTEXT_CHANGED = "ui/notifications/host-context-changed";
const INITIALIZED = "ui/notifications/initialized";
const SIZE_CHANGED = "ui/notifications/size-changed";
const AUSGELIEFERTE_WIDGETS = ["agent-status", "my-number", "calls", "call"];
const KENNUNG_BINDESKRIPT = "function handleHostMessage";
const INITIALIZE = "ui/initialize";
const PROTOKOLLVERSION = "2026-01-26";
const TOOL_RESULT = "ui/notifications/tool-result";
const BREITE = 735;
const HOEHE = 492;
const GEWACHSENE_HOEHE = 600;

const LADEMELDUNGEN = 2;
const UI_READY_FLAG = "__hermesUiReady";
const GEFAELSCHT = "gefälscht";

const VOM_ELTERNFENSTER = (fenster, data) => ({ data, source: fenster.parent });
const FREMDE_ABSENDER = {
  "ein fremdes Fenster": (fenster, data) => ({ data, source: { postMessage() {} } }),
  "das Kartenfenster selbst": (fenster, data) => ({ data, source: fenster }),
  "source null": (fenster, data) => ({ data, source: null }),
  "ohne source": (fenster, data) => ({ data }),
};

let widgets;

before(async () => {
  widgets = await ausgelieferteWidgets();
});

function bindeskript(widget) {
  const skript = skriptbloecke(widgets[widget]).find((inhalt) => inhalt.includes(KENNUNG_BINDESKRIPT));
  assert.ok(skript, `${widget}: das ausgelieferte HTML enthält das Bindeskript`);
  return skript;
}

function makeThemeDoc() {
  return { documentElement: { style: { colorScheme: "" } }, body: { scrollWidth: BREITE, scrollHeight: HOEHE } };
}

const initAntwort = (result) => ({ jsonrpc: "2.0", id: INIT_ID, result });
const kontextWechsel = (params) => ({ jsonrpc: "2.0", method: HOST_CONTEXT_CHANGED, params });
const methoden = (fenster) => fenster.posted.map((message) => message.method);

function handschlagVollstaendig(fenster, fall) {
  assert.ok(methoden(fenster).includes(INITIALIZED), `${fall}: ui/notifications/initialized wird geschickt`);
  assert.ok(methoden(fenster).includes(SIZE_CHANGED), `${fall}: eine Größenmeldung wird geschickt`);
}

function starteAusgeliefertesSkript(skript, doc, zusatz = {}) {
  const empfaenger = [];
  const ladeEmpfaenger = [];
  const fenster = {
    document: doc,
    posted: [],
    addEventListener(art, empfang) {
      if (art === "message") empfaenger.push(empfang);
      if (art === "load") ladeEmpfaenger.push(empfang);
    },
    ...zusatz,
  };
  fenster.parent = { postMessage: (message) => fenster.posted.push(message) };
  vm.runInNewContext(skript, { window: fenster });
  const sendeVon = (absender, data) => empfaenger.forEach((empfang) => empfang(absender(fenster, data)));
  const sende = (data) => sendeVon(VOM_ELTERNFENSTER, data);
  const laden = () => ladeEmpfaenger.forEach((empfang) => empfang({}));
  return { fenster, sende, sendeVon, laden };
}

function makeResizeObserver() {
  const beobachter = { rueckrufe: [], beobachtet: [] };
  beobachter.Klasse = class {
    constructor(rueckruf) {
      beobachter.rueckrufe.push(rueckruf);
    }
    observe(ziel) {
      beobachter.beobachtet.push(ziel);
    }
  };
  return beobachter;
}

const groessen = (fenster) => fenster.posted.filter((message) => message.method === SIZE_CHANGED).map((message) => JSON.parse(JSON.stringify(message.params)));

function makeElement(tag) {
  const element = {
    tag,
    className: "",
    children: [],
    attribute: {},
    text: "",
    get firstChild() {
      return this.children.length ? this.children[0] : null;
    },
    get textContent() {
      return this.text;
    },
    set textContent(wert) {
      this.text = wert;
      this.children = [];
    },
    getAttribute(name) {
      return name in this.attribute ? this.attribute[name] : null;
    },
    setAttribute(name, wert) {
      this.attribute[name] = wert;
    },
    appendChild(kind) {
      this.children.push(kind);
      return kind;
    },
    removeChild(kind) {
      this.children = this.children.filter((vorhanden) => vorhanden !== kind);
      return kind;
    },
  };
  return element;
}

function makeSlotDoc(slots) {
  const doc = makeThemeDoc();
  doc.slots = slots;
  doc.querySelectorAll = (selektor) => {
    const treffer = /^\[data-mcp="(.+)"\]$/.exec(selektor);
    return treffer && slots[treffer[1]] ? [slots[treffer[1]]] : [];
  };
  doc.createElement = (tag) => makeElement(tag);
  return doc;
}

const werkzeugErgebnis = (structuredContent) => ({ jsonrpc: "2.0", method: TOOL_RESULT, params: { structuredContent } });

for (const widget of AUSGELIEFERTE_WIDGETS) {
  test(`${widget}: das ausgelieferte Skript übernimmt theme aus ui/initialize und aus host-context-changed als Farbschema`, () => {
    const doc = makeThemeDoc();
    const { fenster, sende } = starteAusgeliefertesSkript(bindeskript(widget), doc);
    sende(initAntwort({ hostContext: { theme: "light" } }));
    assert.equal(doc.documentElement.style.colorScheme, "light", `${widget}: theme light aus ui/initialize setzt im ausgelieferten Skript das Farbschema light`);
    handschlagVollstaendig(fenster, widget);
    sende(kontextWechsel({ theme: "dark" }));
    assert.equal(doc.documentElement.style.colorScheme, "dark", `${widget}: host-context-changed mit theme dark setzt im ausgelieferten Skript das Farbschema dark`);
    sende(kontextWechsel({ theme: "blue" }));
    assert.equal(doc.documentElement.style.colorScheme, "dark", `${widget}: host-context-changed mit theme blue lässt im ausgelieferten Skript dark stehen`);
  });
}

for (const widget of AUSGELIEFERTE_WIDGETS) {
  test(`${widget}: das ausgelieferte Skript läuft in einem frischen Kontext nur mit window und schickt zuerst ui/initialize, danach size-changed`, () => {
    const { fenster } = starteAusgeliefertesSkript(bindeskript(widget), makeThemeDoc());
    const [erste, zweite] = fenster.posted;
    assert.equal(erste.method, INITIALIZE, `${widget}: die erste Nachricht ist ui/initialize`);
    assert.equal(erste.id, INIT_ID, `${widget}: ui/initialize trägt die id 1`);
    assert.equal(erste.params.protocolVersion, PROTOKOLLVERSION, `${widget}: ui/initialize nennt die Protokollversion ${PROTOKOLLVERSION}`);
    assert.equal(zweite.method, SIZE_CHANGED, `${widget}: danach folgt ui/notifications/size-changed`);
  });

  test(`${widget}: das ausgelieferte Skript meldet die Höhe beim Laden und nach load, ResizeObserver und tool-result erneut`, () => {
    const doc = makeThemeDoc();
    const beobachter = makeResizeObserver();
    const { fenster, sende, laden } = starteAusgeliefertesSkript(bindeskript(widget), doc, { ResizeObserver: beobachter.Klasse });
    assert.deepEqual(groessen(fenster), [{ width: BREITE, height: HOEHE }], `${widget}: sofort beim Laden eine Größenmeldung ${BREITE}x${HOEHE}`);
    assert.deepEqual(beobachter.beobachtet, [doc.body], `${widget}: der ResizeObserver beobachtet den body`);
    doc.body.scrollHeight = GEWACHSENE_HOEHE;
    laden();
    assert.equal(groessen(fenster).at(-1).height, GEWACHSENE_HOEHE, `${widget}: nach dem Ereignis load wird die Höhe ${GEWACHSENE_HOEHE} gemeldet`);
    const vorBeobachter = groessen(fenster).length;
    beobachter.rueckrufe.forEach((rueckruf) => rueckruf([]));
    assert.equal(groessen(fenster).length, vorBeobachter + 1, `${widget}: der ResizeObserver löst genau eine Größenmeldung aus`);
    assert.equal(groessen(fenster).at(-1).height, GEWACHSENE_HOEHE, `${widget}: nach dem ResizeObserver wird die Höhe ${GEWACHSENE_HOEHE} gemeldet`);
    const vorErgebnis = groessen(fenster).length;
    sende(werkzeugErgebnis({}));
    assert.equal(groessen(fenster).length, vorErgebnis + 1, `${widget}: ein tool-result löst genau eine Größenmeldung aus`);
    assert.equal(groessen(fenster).at(-1).height, GEWACHSENE_HOEHE, `${widget}: nach einem tool-result wird die Höhe ${GEWACHSENE_HOEHE} gemeldet`);
  });

  test(`${widget}: das ausgelieferte Skript setzt fremden Text als Text, ohne ein Element zu erzeugen`, () => {
    const zusammenfassung = makeElement("div");
    const doc = makeSlotDoc({ result_summary: zusammenfassung });
    const { sende } = starteAusgeliefertesSkript(bindeskript(widget), doc);
    const fremd = "<img src=x onerror=alert(1)>";
    sende(werkzeugErgebnis({ result_summary: fremd }));
    assert.equal(zusammenfassung.textContent, fremd, `${widget}: result_summary steht wörtlich als Text da`);
    assert.equal(zusammenfassung.children.length, 0, `${widget}: aus dem fremden Text entsteht kein Element`);
  });

  test(`${widget}: das ausgelieferte Skript ignoriert eine unbekannte Nachricht und läuft ohne document ohne Fehler`, () => {
    const status = makeElement("span");
    const doc = makeSlotDoc({ status });
    const { fenster, sende } = starteAusgeliefertesSkript(bindeskript(widget), doc);
    const vorher = fenster.posted.length;
    assert.doesNotThrow(() => sende({ jsonrpc: "2.0", method: "ui/notifications/irgendwas", params: { status: "completed" } }));
    assert.equal(status.textContent, "", `${widget}: eine unbekannte Nachricht ändert kein Feld`);
    assert.equal(fenster.posted.length, vorher, `${widget}: auf eine unbekannte Nachricht folgt keine Meldung`);
    const ohneDokument = { posted: [] };
    ohneDokument.parent = { postMessage: (message) => ohneDokument.posted.push(message) };
    assert.doesNotThrow(() => vm.runInNewContext(bindeskript(widget), { window: ohneDokument }), `${widget}: ein Fenster ohne document wirft keinen Fehler`);
    assert.deepEqual(ohneDokument.posted, [], `${widget}: ein Fenster ohne document schickt nichts`);
  });
}

test("calls: ein tool-result mit einem abgeschlossenen Anruf zeigt im ausgelieferten Skript eine Zeile mit Completed", () => {
  const liste = makeElement("div");
  liste.setAttribute("data-mcp-row", "direction,counterparty,status");
  const doc = makeSlotDoc({ calls: liste });
  const { sende } = starteAusgeliefertesSkript(bindeskript("calls"), doc);
  sende(werkzeugErgebnis({ calls: [{ direction: "outbound", counterparty: "+4930", status: "completed" }] }));
  assert.equal(liste.children.length, 1, "calls: genau eine Zeile für den einen Anruf");
  const [zeile] = liste.children;
  const statuszelle = zeile.children.find((zelle) => zelle.attribute["data-field"] === "status");
  assert.equal(statuszelle.textContent, "Completed", "calls: die Statuszelle zeigt Completed");
  assert.equal(statuszelle.attribute["data-i18n"], "Completed", "calls: die Statuszelle trägt data-i18n Completed");
});

function dreiHostNachrichten(senden) {
  senden(initAntwort({ hostContext: { theme: "light" } }));
  senden(kontextWechsel({ theme: "dark" }));
  senden(werkzeugErgebnis({ result_summary: GEFAELSCHT }));
}

for (const widget of AUSGELIEFERTE_WIDGETS) {
  for (const [absenderName, absender] of Object.entries(FREMDE_ABSENDER)) {
    test(`${widget}: die Brücke verwirft Nachrichten von ${absenderName} vollständig, danach wirkt dieselbe Nachricht vom Elternfenster`, () => {
      const zusammenfassung = makeElement("div");
      const doc = makeSlotDoc({ result_summary: zusammenfassung });
      const { fenster, sendeVon } = starteAusgeliefertesSkript(bindeskript(widget), doc);
      assert.equal(fenster.posted.length, LADEMELDUNGEN, `${widget}: beim Laden gehen genau ui/initialize und size-changed hinaus`);
      assert.doesNotThrow(() => dreiHostNachrichten((data) => sendeVon(absender, data)), `${widget}: eine Nachricht von ${absenderName} wirft keinen Fehler`);
      assert.equal(doc.documentElement.style.colorScheme, "", `${widget}: eine Nachricht von ${absenderName} setzt kein Farbschema`);
      assert.equal(zusammenfassung.textContent, "", `${widget}: ein tool-result von ${absenderName} füllt kein Feld`);
      assert.equal(fenster[UI_READY_FLAG], undefined, `${widget}: eine Antwort auf ui/initialize von ${absenderName} setzt kein Bereit-Signal`);
      assert.deepEqual(methoden(fenster), [INITIALIZE, SIZE_CHANGED], `${widget}: auf Nachrichten von ${absenderName} geht keine weitere Nachricht an das Chat-Programm`);
      dreiHostNachrichten((data) => sendeVon(VOM_ELTERNFENSTER, data));
      assert.equal(doc.documentElement.style.colorScheme, "dark", `${widget}: nach dem Verwerfen setzt das Elternfenster das Farbschema`);
      assert.ok(methoden(fenster).includes(INITIALIZED), `${widget}: nach dem Verwerfen schickt die Karte auf die Antwort des Elternfensters ui/notifications/initialized`);
      assert.equal(fenster[UI_READY_FLAG], true, `${widget}: nach dem Verwerfen setzt die Antwort des Elternfensters das Bereit-Signal`);
      assert.equal(zusammenfassung.textContent, GEFAELSCHT, `${widget}: nach dem Verwerfen füllt ein tool-result des Elternfensters das Feld`);
    });
  }
}
