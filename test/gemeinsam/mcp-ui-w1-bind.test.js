import { test } from "node:test";
import assert from "node:assert/strict";

const FELDER_DATEI = "src/ui/widgets/gemeinsam/bruecke-felder.ts";
const HOST_DATEI = "src/ui/widgets/gemeinsam/bruecke-host.ts";
const FELDER_FUNKTIONEN = ["renderLines", "rowFields", "renderRows", "applyField", "bind"];
const HOST_FUNKTIONEN = ["postToHost", "reportSize", "signalUiReady", "applyHostTheme", "handleHostMessage", "run"];

const felderModul = await import("../../src/ui/widgets/gemeinsam/bruecke-felder.ts").catch(() => ({}));
const hostModul = await import("../../src/ui/widgets/gemeinsam/bruecke-host.ts").catch(() => ({}));

function mitFunktionen(modul, datei, namen) {
  for (const name of namen) assert.equal(typeof modul[name], "function", `${datei} stellt ${name} bereit`);
  return modul;
}

const felder = () => mitFunktionen(felderModul, FELDER_DATEI, FELDER_FUNKTIONEN);
const host = () => mitFunktionen(hostModul, HOST_DATEI, HOST_FUNKTIONEN);

function makeEl() {
  return {
    className: "",
    children: [],
    _text: "",
    _attrs: {},
    get firstChild() {
      return this.children.length ? this.children[0] : null;
    },
    get textContent() {
      return this._text;
    },
    set textContent(v) {
      this._text = v;
      this.children = [];
    },
    getAttribute(name) {
      return name in this._attrs ? this._attrs[name] : null;
    },
    setAttribute(name, value) {
      this._attrs[name] = value;
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      this.children = this.children.filter((c) => c !== child);
      return child;
    },
  };
}

function makeDoc(slotKeys) {
  const slots = new Map();
  for (const key of slotKeys) slots.set(key, [makeEl()]);
  return {
    slots,
    querySelectorAll(selector) {
      const m = selector.match(/^\[data-mcp="(.+)"\]$/);
      const key = m ? m[1] : null;
      return slots.has(key) ? slots.get(key) : [];
    },
    createElement() {
      return makeEl();
    },
  };
}

const slot = (doc, key) => doc.slots.get(key)[0];

function makeRoot(doc) {
  let messageHandler = null;
  const root = {
    document: doc,
    parent: { postMessage: (msg) => root.posted.push(msg) },
    addEventListener: (type, h) => {
      if (type === "message") messageHandler = h;
    },
    posted: [],
    emit: (data) => messageHandler && messageHandler({ data, source: root.parent }),
  };
  return root;
}

test("T-W1-AC4: Array-Feld -> je Zeile ein <div class=turn>; erneutes Binden doppelt nicht", () => {
  const { bind } = felder();
  const doc = makeDoc(["last_transcript_lines"]);
  const lines = ["hi", "yo"];
  bind(doc, { last_transcript_lines: lines });
  const container = slot(doc, "last_transcript_lines");
  assert.equal(container.children.length, 2, "zwei Zeilen-Knoten");
  assert.deepEqual(container.children.map((c) => c.className), ["turn", "turn"]);
  assert.deepEqual(container.children.map((c) => c.textContent), lines);

  bind(doc, { last_transcript_lines: ["again"] });
  assert.equal(container.children.length, 1, "vorher geleert, kein Doppeln");
  assert.equal(container.children[0].textContent, "again");
});

test("T-W1-AC5: unbekannte Schluessel + null/undefined-Werte aendern keinen Slot", () => {
  const { bind } = felder();
  const doc = makeDoc(["status"]);
  assert.doesNotThrow(() => bind(doc, { unknown_key: "x", status: null, missing: undefined }));
  assert.equal(slot(doc, "status").textContent, "", "null-Wert uebersprungen -> Slot unberuehrt");
});

test("T-W1-AC6: MCP-Apps-Handshake - ui/initialize beim Laden, tool-result bindet structuredContent", () => {
  const { run } = host();
  const doc = makeDoc(["status", "call_id"]);
  const root = makeRoot(doc);
  run(root);

  assert.equal(root.posted[0].method, "ui/initialize", "erste Nachricht = ui/initialize");
  assert.equal(root.posted[0].id, 1);
  assert.equal(root.posted[0].params.protocolVersion, "2026-01-26");
  assert.ok(
    root.posted[0].params.appInfo && typeof root.posted[0].params.appInfo.name === "string",
    "ui/initialize traegt appInfo {name,version} (Spec-Pflicht)",
  );
  assert.ok(!("clientInfo" in root.posted[0].params), "kein clientInfo (vom Host abgelehnt)");

  assert.ok(
    root.posted.some((m) => m.method === "ui/notifications/size-changed"),
    "Hoehe proaktiv gemeldet (vor jeder Host-Antwort)",
  );

  root.emit({ jsonrpc: "2.0", id: 1, result: { hostContext: {} } });
  assert.ok(root.posted.some((m) => m.method === "ui/notifications/initialized"), "initialized bestaetigt");
  assert.ok(root.posted.some((m) => m.method === "ui/notifications/size-changed"), "Hoehe gemeldet");

  root.emit({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { status: "in_progress", call_id: "c1" } },
  });
  assert.equal(slot(doc, "status").textContent, "in_progress", "structuredContent gebunden");
  assert.equal(slot(doc, "call_id").textContent, "c1");
});

test("Status, Dauer, Ergebnis und Gesprächszeilen erscheinen in ihren Feldern", () => {
  const { bind } = felder();
  const statusDoc = makeDoc(["status", "duration_s", "last_transcript_lines", "call_id"]);
  bind(statusDoc, {
    call_id: "call_1",
    status: "in_progress",
    duration_s: 42,
    last_transcript_lines: [{ role: "agent", text: "hallo" }],
  });
  assert.equal(slot(statusDoc, "status").textContent, "in_progress");
  assert.equal(slot(statusDoc, "duration_s").textContent, "42", "Zahl als String");
  assert.equal(slot(statusDoc, "call_id").textContent, "call_1");
  assert.equal(slot(statusDoc, "last_transcript_lines").children.length, 1);

  const transcriptDoc = makeDoc(["objective_achieved", "result_summary", "call_id"]);
  bind(transcriptDoc, {
    call_id: "call_2",
    result_summary: "Termin gebucht.",
    objective_achieved: true,
  });
  assert.equal(slot(transcriptDoc, "objective_achieved").textContent, "true", "boolean als String");
  assert.equal(slot(transcriptDoc, "result_summary").textContent, "Termin gebucht.");
  assert.equal(slot(transcriptDoc, "call_id").textContent, "call_2");
});

test("Steht ein Feld zweimal auf der Karte, zeigen beide Stellen den Wert", () => {
  const { bind } = felder();
  const doc = makeDoc([]);
  doc.slots.set("status", [makeEl(), makeEl()]);
  bind(doc, { status: "done" });
  assert.deepEqual(doc.slots.get("status").map((e) => e.textContent), ["done", "done"]);
});

test("T-Wb-BIND2: renderRows - je Objekt eine Row mit Zellen je Feld; fehlend -> leere Zelle", () => {
  const { renderRows } = felder();
  const doc = { createElement: () => makeEl() };
  const container = makeEl();
  const fields = ["counterparty", "status", "summary"];
  container.setAttribute("data-mcp-row", fields.join(","));
  renderRows(doc, container, [
    { counterparty: "+49170", status: "completed", summary: "Termin" },
    { counterparty: "+49160", status: "dialing" },
  ]);

  assert.equal(container.children.length, 2, "zwei Rows");
  assert.deepEqual(container.children.map((r) => r.className), ["row", "row"]);
  const [row0, row1] = container.children;
  assert.deepEqual(row0.children.map((c) => c.className), ["cell", "cell", "cell"]);
  assert.deepEqual(row0.children.map((c) => c.getAttribute("data-field")), fields, "data-field je Zelle");
  assert.deepEqual(row0.children.map((c) => c.textContent), ["+49170", "Completed", "Termin"]);
  assert.equal(row1.children[2].textContent, "", "fehlendes Feld -> leere Zelle");

  renderRows(doc, container, [{ counterparty: "+49150", status: "failed" }]);
  assert.equal(container.children.length, 1, "vorher geleert");
  const [verbleibend] = container.children;
  assert.deepEqual(verbleibend.children.map((c) => c.getAttribute("data-field")), fields, "Felder weiter aus data-mcp-row");
});

test("T-Wb-BIND3: renderRows XSS - Feldwert landet als textContent, nie als Markup", () => {
  const { renderRows } = felder();
  const doc = { createElement: () => makeEl() };
  const container = makeEl();
  container.setAttribute("data-mcp-row", "summary");
  const payload = '<img src=x onerror=alert(1)>';
  renderRows(doc, container, [{ summary: payload }]);
  const cell = container.children[0].children[0];
  assert.equal(cell.textContent, payload, "roh als Text");
  assert.equal(cell.children.length, 0, "kein erzeugtes DOM-Kind (kein Markup-Parsing)");
});

test("T-Wb-BIND5: bind end-to-end - { calls: [...] } in den data-mcp=calls-Slot", () => {
  const { bind } = felder();
  const doc = makeDoc(["calls"]);
  slot(doc, "calls").setAttribute("data-mcp-row", "direction,counterparty,status,startedAt,result_summary");
  bind(doc, {
    calls: [
      { id: "c1", direction: "outbound", counterparty: "+49170", status: "completed", startedAt: "Fr 11:59", result_summary: "ok" },
      { id: "c2", direction: "inbound", counterparty: "+49160", status: "dialing", startedAt: "Fr 12:10" },
    ],
  });
  const container = slot(doc, "calls");
  assert.equal(container.children.length, 2, "zwei Call-Rows");
  assert.deepEqual(container.children[0].children.map((c) => c.getAttribute("data-field")),
    ["direction", "counterparty", "status", "startedAt", "result_summary"]);
  assert.equal(container.children[1].children[4].textContent, "", "c2 ohne result_summary -> leere Zelle");
});

const FELDER = "direction,counterparty,status";
const UEBERSETZT = { uebersetze: (schluessel) => `de:${schluessel}` };

function zeichne(eintraege, { i18n, mitDefaultView = true } = {}) {
  const { renderRows } = felder();
  const doc = { createElement: () => makeEl() };
  if (mitDefaultView) doc.defaultView = { HermesI18n: i18n };
  const container = makeEl();
  container._attrs["data-mcp-row"] = FELDER;
  renderRows(doc, container, eintraege);
  return container.children;
}

const zellen = (zeilen) => zeilen.map((zeile) => zeile.children);
const texte = (zeilen) => zellen(zeilen).map((reihe) => reihe.map((zelle) => zelle.textContent));
const EINTRAG = { direction: "outbound", counterparty: "+4930", status: "completed" };

test("WSP-13 (Anrufzeile, Beschriftung) - ohne nutzbares Woerterbuch bleibt die englische Beschriftung stehen, mit ihm erscheint die uebersetzte", () => {
  const faelle = [
    { name: "kein HermesI18n", optionen: { i18n: undefined }, erwartet: ["Outbound", "+4930", "Completed"] },
    { name: "HermesI18n ohne uebersetze", optionen: { i18n: {} }, erwartet: ["Outbound", "+4930", "Completed"] },
    { name: "uebersetze ist keine Funktion", optionen: { i18n: { uebersetze: "Completed" } }, erwartet: ["Outbound", "+4930", "Completed"] },
    { name: "kein defaultView", optionen: { mitDefaultView: false }, erwartet: ["Outbound", "+4930", "Completed"] },
    { name: "uebersetzendes uebersetze", optionen: { i18n: UEBERSETZT }, erwartet: ["de:Outbound", "+4930", "de:Completed"] },
  ];
  for (const { name, optionen, erwartet } of faelle) {
    assert.deepEqual(texte(zeichne([EINTRAG], optionen))[0], erwartet, name);
  }
});

test("WSP-14 (Anrufzeile, Leerwert) - ein fehlender oder leerer Wert ergibt eine leere Zelle, auch bei Feldern mit Beschriftung", () => {
  const eintraege = [
    { direction: null, counterparty: null, status: null },
    { direction: undefined, counterparty: undefined, status: undefined },
    {},
  ];
  for (const reihe of texte(zeichne(eintraege, { i18n: UEBERSETZT }))) assert.deepEqual(reihe, ["", "", ""]);
  const [zeile] = zellen(zeichne([{ status: null }], { i18n: UEBERSETZT }));
  assert.deepEqual(zeile.map((zelle) => zelle._attrs["data-i18n"] ?? null), [null, null, null]);
});

test("WSP-15 (Anrufzeile, Markierung) - nur Zellen mit Beschriftung tragen data-i18n mit dem englischen Schluessel, Inhalte nie", () => {
  const eintraege = [EINTRAG, { direction: "inbound", counterparty: "+4931", status: "neuer_status" }, { direction: "weder", counterparty: "x", status: "failed" }];
  const markierungen = zellen(zeichne(eintraege, { i18n: UEBERSETZT })).map((reihe) => reihe.map((zelle) => zelle._attrs["data-i18n"] ?? null));
  assert.deepEqual(markierungen, [
    ["Outbound", null, "Completed"],
    ["Inbound", null, "Result unknown"],
    [null, null, "Failed"],
  ]);
  assert.deepEqual(texte(zeichne(eintraege, { i18n: UEBERSETZT })).map((reihe) => reihe[0]), ["de:Outbound", "de:Inbound", "weder"]);
});

const INITIALIZED = "ui/notifications/initialized";
const SIZE_CHANGED = "ui/notifications/size-changed";

function makeThemeDoc() {
  return { documentElement: { style: { colorScheme: "" } }, body: { scrollWidth: 735, scrollHeight: 492 } };
}

function makeThemeRoot(doc) {
  const root = {
    document: doc,
    posted: [],
    parent: { postMessage: (message) => root.posted.push(message) },
  };
  return root;
}

const initAntwort = (result) => ({ jsonrpc: "2.0", id: hostModul.INIT_ID, result });
const kontextWechsel = (params) => ({ jsonrpc: "2.0", method: hostModul.METHOD_HOST_CONTEXT_CHANGED, params });
const methoden = (root) => root.posted.map((message) => message.method);

function handschlagVollstaendig(root, fall) {
  assert.ok(methoden(root).includes(INITIALIZED), `${fall}: ui/notifications/initialized wird geschickt`);
  assert.ok(methoden(root).includes(SIZE_CHANGED), `${fall}: eine Größenmeldung wird geschickt`);
}

const GUELTIGE_THEMES = [
  { theme: "dark", farbschema: "dark" },
  { theme: "light", farbschema: "light" },
];

test("Ein Fehler beim Setzen des Farbschemas verhindert weder initialized noch die Größenmeldung", () => {
  const { handleHostMessage } = host();
  const doc = makeThemeDoc();
  Object.defineProperty(doc.documentElement, "style", {
    get() {
      throw new Error("style nicht verfügbar");
    },
  });
  const root = makeThemeRoot(doc);
  assert.doesNotThrow(() => handleHostMessage(root, doc, initAntwort({ hostContext: { theme: "dark" } })));
  handschlagVollstaendig(root, "style wirft");
  const docMitSetzer = makeThemeDoc();
  docMitSetzer.documentElement.style = {
    get colorScheme() {
      return "";
    },
    set colorScheme(wert) {
      throw new Error("colorScheme nicht setzbar: " + wert);
    },
  };
  const rootMitSetzer = makeThemeRoot(docMitSetzer);
  assert.doesNotThrow(() => handleHostMessage(rootMitSetzer, docMitSetzer, initAntwort({ hostContext: { theme: "light" } })));
  handschlagVollstaendig(rootMitSetzer, "Setzen wirft");
  const docNachFehler = makeThemeDoc();
  const rootNachFehler = makeThemeRoot(docNachFehler);
  handleHostMessage(rootNachFehler, docNachFehler, initAntwort({ hostContext: { theme: "dark" } }));
  assert.equal(docNachFehler.documentElement.style.colorScheme, "dark", "ein Dokument mit setzbarem Stil bekommt das Farbschema dark");
});

const UNGUELTIGE_KONTEXTE = [
  { fall: "theme blue", result: { hostContext: { theme: "blue" } } },
  { fall: "theme als Zahl 5", result: { hostContext: { theme: 5 } } },
  { fall: "theme null", result: { hostContext: { theme: null } } },
  { fall: "theme fehlt", result: { hostContext: {} } },
  { fall: "hostContext fehlt", result: {} },
  { fall: "hostContext null", result: { hostContext: null } },
  { fall: "hostContext als Text", result: { hostContext: "dark" } },
];

test("Ungültiges oder fehlendes theme erklärt kein Farbschema, ein später gemeldetes gültiges theme gilt dann", () => {
  const { handleHostMessage } = host();
  for (const { fall, result } of UNGUELTIGE_KONTEXTE) {
    const doc = makeThemeDoc();
    const root = makeThemeRoot(doc);
    handleHostMessage(root, doc, initAntwort(result));
    assert.equal(doc.documentElement.style.colorScheme, "", `${fall}: das Dokument erklärt kein Farbschema`);
    handschlagVollstaendig(root, fall);
    handleHostMessage(root, doc, kontextWechsel({ theme: "dark" }));
    assert.equal(doc.documentElement.style.colorScheme, "dark", `${fall}: ein später gemeldetes theme dark setzt das Farbschema dark`);
  }
});

test("host-context-changed mit ungültigem theme lässt das vorige Farbschema stehen, ein gültiges wechselt es", () => {
  const { handleHostMessage } = host();
  const doc = makeThemeDoc();
  const root = makeThemeRoot(doc);
  handleHostMessage(root, doc, initAntwort({ hostContext: { theme: "dark" } }));
  assert.equal(doc.documentElement.style.colorScheme, "dark", "theme dark aus ui/initialize setzt das Farbschema dark");
  for (const params of [{ theme: "blue" }, { theme: 5 }, { theme: null }, {}, null, { theme: "light dark" }]) {
    handleHostMessage(root, doc, kontextWechsel(params));
    assert.equal(doc.documentElement.style.colorScheme, "dark", `host-context-changed mit ${JSON.stringify(params)} lässt dark stehen`);
  }
  handleHostMessage(root, doc, kontextWechsel({ theme: "light" }));
  assert.equal(doc.documentElement.style.colorScheme, "light", "host-context-changed mit theme light wechselt auf light");
  handleHostMessage(root, doc, kontextWechsel({ theme: "dark", locale: "de-DE" }));
  assert.equal(doc.documentElement.style.colorScheme, "dark", "host-context-changed mit theme dark wechselt zurück auf dark");
});

function dokumentMitStilvariablen() {
  const variablen = {};
  const doc = makeThemeDoc();
  const style = doc.documentElement.style;
  style.setProperty = function (name, wert) {
    if (this !== style) throw new TypeError("Illegal invocation");
    variablen[name] = wert;
  };
  return { doc, variablen };
}

test("Meldet das Chat-Programm beim Start hell oder dunkel, trägt das Dokument genau diesen Wert in --farbschema, aus dem die Karte ihre Farben nimmt", () => {
  const { handleHostMessage } = host();
  for (const { theme, farbschema } of GUELTIGE_THEMES) {
    const { doc, variablen } = dokumentMitStilvariablen();
    handleHostMessage(makeThemeRoot(doc), doc, initAntwort({ hostContext: { theme } }));
    assert.deepEqual(variablen, { "--farbschema": farbschema }, `theme ${theme}`);
  }
});

test("Wechselt das Chat-Programm von hell auf dunkel, folgt --farbschema, ein danach gemeldetes ungültiges theme ändert nichts", () => {
  const { handleHostMessage } = host();
  const { doc, variablen } = dokumentMitStilvariablen();
  const root = makeThemeRoot(doc);
  handleHostMessage(root, doc, initAntwort({ hostContext: { theme: "light" } }));
  handleHostMessage(root, doc, kontextWechsel({ theme: "dark" }));
  assert.deepEqual(variablen, { "--farbschema": "dark" }, "nach dem Wechsel auf dark");
  handleHostMessage(root, doc, kontextWechsel({ theme: "blue" }));
  assert.deepEqual(variablen, { "--farbschema": "dark" }, "theme blue lässt dark stehen");
});

test("Meldet das Chat-Programm beim Start kein gültiges theme, bleibt --farbschema ungesetzt und die Karte folgt dem Gerät", () => {
  const { handleHostMessage } = host();
  for (const { fall, result } of UNGUELTIGE_KONTEXTE) {
    const { doc, variablen } = dokumentMitStilvariablen();
    handleHostMessage(makeThemeRoot(doc), doc, initAntwort(result));
    assert.deepEqual(variablen, {}, fall);
  }
});
