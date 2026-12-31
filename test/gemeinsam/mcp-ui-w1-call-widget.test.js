import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { signalUiReady, UI_READY_FLAG } from "../../src/ui/widgets/gemeinsam/bruecke-host.ts";
import { WING_PNG } from "../../design-system/components/brand/wing-image.js";
import { legacySnapshotTestdatenbank } from "../mcp-draht-pfade.js";
import { zeilenIm } from "../helpers/anrufkarte-ergebniszeile.js";
import { anrufMeta } from "../helpers/widget-beschriftungen-de-fr.js";

const { resources, inhalte } = await legacySnapshotTestdatenbank({ MCP_UI_ENABLED: "true" }, { ressourcen: true });
const CALL_RESSOURCE = resources.find(({ name }) => name === "call");
const CALL_HTML = inhalte[CALL_RESSOURCE.uri];

const SLOT_NAMES = [
  "status",
  "call_id",
];
const DISPLAY_SELECTORS = [
  "[data-duration-display]",
  "[data-fach]",
];

function makeFakeElement() {
  const listeners = {};
  return {
    _text: "",
    className: "",
    children: [],
    style: {},
    disabled: false,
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
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      this.children = this.children.filter((c) => c !== child);
      return child;
    },
    addEventListener(type, handler) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(handler);
    },
    click() {
      for (const h of listeners.click || []) h();
    },
  };
}

function makeFakeDocument() {
  const bySelector = new Map();
  for (const name of SLOT_NAMES) bySelector.set(`[data-mcp="${name}"]`, makeFakeElement());
  for (const sel of DISPLAY_SELECTORS) bySelector.set(sel, makeFakeElement());
  bySelector.set("[data-cancel]", makeFakeElement());
  const wingEl = makeFakeElement();
  wingEl.className = "wing wing--dark wing--idle";
  bySelector.set("[data-wing]", wingEl);
  bySelector.set("[data-wing-canvas]", makeFakeElement());
  const wingImg = makeFakeElement();
  wingImg.src = "data:image/png;base64,FAKE";
  bySelector.set("[data-wing] img", wingImg);
  bySelector.set("[data-hud-phase]", makeFakeElement());
  return {
    querySelector: (sel) => bySelector.get(sel) || null,
    querySelectorAll: () => [],
    documentElement: { lang: "" },
    createElement: () => makeFakeElement(),
    slot: (name) => bySelector.get(`[data-mcp="${name}"]`),
    fach: () => zeilenIm(bySelector.get("[data-fach]")),
    cancelButton: () => bySelector.get("[data-cancel]"),
    hudPhase: () => bySelector.get("[data-hud-phase]"),
  };
}

function crossRealmPlain(value) {
  return JSON.parse(JSON.stringify(value));
}

const KENNUNG_BRUECKE = "function handleHostMessage";

function skriptInhalte(html) {
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((treffer) => treffer[1]);
}

function ownScriptSource() {
  const eigene = skriptInhalte(CALL_HTML).filter((inhalt) => !inhalt.includes(KENNUNG_BRUECKE));
  assert.ok(eigene.length >= 1, "eigenes Inline-Skript in call.html gefunden");
  return eigene[eigene.length - 1];
}

function brueckenSkript() {
  const bloecke = skriptInhalte(CALL_HTML).filter((inhalt) => inhalt.includes(KENNUNG_BRUECKE));
  assert.equal(bloecke.length, 1, "call.html enthaelt genau einen Bruecken-Block");
  return bloecke[0];
}

function zuLaufendeSkripte(options) {
  if (!(options && options.mitBruecke)) return [ownScriptSource()];
  const eigenes = ownScriptSource();
  const bruecke = brueckenSkript();
  return skriptInhalte(CALL_HTML).filter((inhalt) => inhalt === eigenes || inhalt === bruecke);
}

function runOwnScript(doc, options) {
  const sandbox = {};
  sandbox.document = doc;
  sandbox.window = sandbox;
  sandbox._posted = [];
  sandbox.parent = { postMessage: (msg) => sandbox._posted.push(msg) };
  const listeners = {};
  sandbox.addEventListener = (type, handler) => {
    listeners[type] = listeners[type] || [];
    listeners[type].push(handler);
  };
  sandbox.CustomEvent = function CustomEvent(type) { this.type = type; };
  sandbox.dispatchEvent = (event) => {
    for (const h of listeners[event.type] || []) h(event);
  };

  const intervalFns = new Map();
  let intervalSeq = 0;
  sandbox.setInterval = (fn) => {
    intervalSeq += 1;
    intervalFns.set(intervalSeq, fn);
    return intervalSeq;
  };
  sandbox.clearInterval = (id) => intervalFns.delete(id);

  const timeoutFns = new Map();
  let timeoutSeq = 0;
  sandbox.setTimeout = (fn) => {
    timeoutSeq += 1;
    timeoutFns.set(timeoutSeq, fn);
    return timeoutSeq;
  };
  sandbox.clearTimeout = (id) => timeoutFns.delete(id);

  const netzaufrufe = [];
  for (const weg of ["fetch", "XMLHttpRequest", "WebSocket"])
    sandbox[weg] = function netzweg() {
      netzaufrufe.push(weg);
      return new Promise(() => {});
    };

  if (options && options.readyBeforeScript) sandbox[UI_READY_FLAG] = true;

  vm.createContext(sandbox);
  for (const skript of zuLaufendeSkripte(options)) vm.runInContext(skript, sandbox);

  return {
    emit: (data) => {
      for (const h of listeners.message || []) h({ data, source: sandbox.parent });
    },
    posted: sandbox._posted,
    netzaufrufe,
    intervalFns,
    timeoutFns,
    fireInterval: () => {
      for (const fn of intervalFns.values()) fn();
    },
    fireTimeout: () => {
      for (const fn of timeoutFns.values()) fn();
    },
    uiReady: () => signalUiReady(sandbox),
  };
}

function karteMitAnruf() {
  const doc = makeFakeDocument();
  const env = runOwnScript(doc);
  env.uiReady();
  doc.slot("call_id").textContent = "call_1";
  const melde = (felder) =>
    env.emit({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { structuredContent: { call_id: "call_1", failure_reason: null, last_transcript_lines: [], ...felder } },
    });
  const ergebnisabrufe = () => env.posted.filter(({ params }) => params?.name === "get_call_result");
  return { doc, env, melde, ergebnisabrufe };
}

const IM_GESPRAECH = { status: "in_progress", duration_s: 5, last_transcript_lines: [{ role: "agent", text: "hallo" }] };
const AUFGELEGT = { status: "completed", duration_s: 42 };

test("Waehrend des Gespraechs zeigt die Karte den letzten Satz, der Anruf laesst sich abbrechen, und nach einem Ergebnis fragt sie noch nicht", () => {
  const { doc, melde, ergebnisabrufe } = karteMitAnruf();
  melde(IM_GESPRAECH);
  assert.deepEqual(doc.fach(), ["Hermes", "hallo"]);
  assert.equal(doc.cancelButton().disabled, false);
  assert.notEqual(doc.cancelButton().style.display, "none");
  assert.equal(ergebnisabrufe().length, 0);
});

test("Ist der Anruf beendet, zeigt die Karte die Dauer 0:42 und keinen Abbrechen-Knopf mehr", () => {
  const { doc, melde } = karteMitAnruf();
  melde(IM_GESPRAECH);
  melde(AUFGELEGT);
  assert.equal(doc.querySelector("[data-duration-display]").textContent, "0:42");
  assert.equal(doc.cancelButton().disabled, true);
  assert.equal(doc.cancelButton().style.display, "none");
});

test("Ist der Anruf beendet, fragt die Karte nicht weiter nach dem Stand", () => {
  const { env, melde } = karteMitAnruf();
  melde(IM_GESPRAECH);
  melde(AUFGELEGT);
  assert.equal(env.intervalFns.size, 0, "der Abfragetakt laeuft weiter");
  assert.equal(env.timeoutFns.size, 0, "die Frist von 15 Sekunden laeuft weiter");
});

test("Der letzte Satz bleibt nach dem Auflegen stehen, bis das Ergebnis ihn ersetzt, und die Karte holt das Ergebnis genau einmal", () => {
  const { doc, env, melde, ergebnisabrufe } = karteMitAnruf();
  melde(IM_GESPRAECH);
  melde(AUFGELEGT);
  assert.deepEqual(doc.fach(), ["Hermes", "hallo"]);
  assert.equal(ergebnisabrufe().length, 1);

  env.emit({ jsonrpc: "2.0", id: ergebnisabrufe()[0].id, result: { structuredContent: { call_id: "call_1", result_summary: "Termin gebucht." } } });
  assert.deepEqual(doc.fach(), ["Termin gebucht."]);

  melde({ ...AUFGELEGT, duration_s: 43 });
  assert.equal(ergebnisabrufe().length, 1);
});

test("T-W1-call-G3: Terminal-Notification (completed) VOR dem Handshake verliert get_call_result nicht dauerhaft - der Poll-Tick nach dem Handshake holt ihn nach", () => {
  const doc = makeFakeDocument();
  const env = runOwnScript(doc);

  env.emit({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: {
      structuredContent: { call_id: "call_1", status: "completed", duration_s: 42, last_transcript_lines: [], failure_reason: null },
    },
  });
  assert.equal(env.posted.length, 0, "get_call_result-Versuch scheitert am ready-Gate - noch kein Versand");

  env.uiReady();

  assert.equal(env.posted.length, 1, "erster Versand nach dem Handshake ist der Poll-Tick, nicht der nachgeholte Transcript-Fetch");
  assert.equal(env.posted[0].params.name, "get_call_status");

  env.emit({
    jsonrpc: "2.0",
    id: env.posted[0].id,
    result: { structuredContent: { call_id: "call_1", status: "completed", duration_s: 42, last_transcript_lines: [], failure_reason: null } },
  });

  const transcriptReqs = env.posted.filter((m) => m.params && m.params.name === "get_call_result");
  assert.equal(transcriptReqs.length, 1, "get_call_result wird nach dem Handshake nachgeholt");
});

test("T-W1-call-F1-tick: ein Poll-Tick postet GENAU EINE Nachricht, Methode tools/call", () => {
  const doc = makeFakeDocument();
  const env = runOwnScript(doc);
  env.uiReady();
  doc.slot("call_id").textContent = "call_1";

  env.posted.length = 0;
  env.fireInterval();

  assert.equal(env.posted.length, 1, "genau ein Versuch pro Tick");
  assert.equal(env.posted[0].method, "tools/call");
  assert.equal(env.posted[0].params.name, "get_call_status");
  assert.deepEqual(crossRealmPlain(env.posted[0].params.arguments), { call_id: "call_1", language: "en" }, "ohne Sprache von place_call fragt die Karte mit en nach");
});

test("Szenario 3: Bruecken-Block und eigenes Skript von call im selben Fenster - erst nach der Antwort auf ui/initialize genau ein tools/call get_call_status fuer call_1", () => {
  const doc = makeFakeDocument();
  doc.slot("call_id").textContent = "call_1";
  const env = runOwnScript(doc, { mitBruecke: true });

  const methodenVorher = env.posted.map((message) => message.method);
  assert.equal(methodenVorher[0], "ui/initialize", "die Bruecke schickt beim Laden zuerst ui/initialize");
  assert.ok(!methodenVorher.includes("tools/call"), "kein tools/call vor der Antwort auf ui/initialize");

  env.posted.length = 0;
  env.emit({ jsonrpc: "2.0", id: 1, result: { hostContext: {} } });

  const methodenNachher = env.posted.map((message) => message.method);
  assert.ok(methodenNachher.includes("ui/notifications/initialized"), "nach der Antwort schickt die Karte ui/notifications/initialized");
  const werkzeugaufrufe = env.posted.filter((message) => message.method === "tools/call");
  assert.equal(werkzeugaufrufe.length, 1, "nach der Antwort genau ein tools/call");
  const [{ params: aufruf }] = werkzeugaufrufe;
  assert.equal(aufruf.name, "get_call_status");
  assert.equal(aufruf.arguments.call_id, "call_1");
});

test("T-W1-call-F2-late-safe: Flag schon gesetzt, bevor das Inline-Skript laeuft -> Sofortstart", () => {
  const doc = makeFakeDocument();
  doc.slot("call_id").textContent = "call_1";
  const env = runOwnScript(doc, { readyBeforeScript: true });

  assert.equal(env.posted.length, 1, "sofortiger tools/call-Versuch (Remount-/Reihenfolge-Fall)");
  assert.equal(env.posted[0].method, "tools/call");
  assert.equal(env.intervalFns.size, 1, "Poll-Timer laeuft sofort");
});

test("T-W1-call-AC7e: Nach einem gescheiterten Anruf nennt die Karte den Grund in Worten und sperrt den Abbrechen-Knopf", () => {
  const doc = makeFakeDocument();
  const env = runOwnScript(doc);
  doc.slot("call_id").textContent = "call_1";

  env.emit({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: {
      structuredContent: {
        call_id: "call_1",
        status: "failed",
        duration_s: 12,
        last_transcript_lines: [],
        failure_reason: "busy",
      },
    },
  });

  assert.deepEqual(doc.fach(), ["Reason", "Busy"]);
  assert.equal(doc.cancelButton().disabled, true);

  const doc2 = makeFakeDocument();
  const env2 = runOwnScript(doc2);
  doc2.slot("call_id").textContent = "call_2";
  env2.emit({ jsonrpc: "2.0", method: "ui/notifications/tool-result",
    params: { structuredContent: { call_id: "call_2", status: "failed", duration_s: 1, last_transcript_lines: [], failure_reason: "failed:487" } } });
  assert.deepEqual(doc2.fach(), ["Reason", "Failed"]);
  env2.emit({ jsonrpc: "2.0", method: "ui/notifications/tool-result",
    params: { structuredContent: { call_id: "call_2", status: "failed", duration_s: 1, last_transcript_lines: [], failure_reason: "sonderfall-token" } } });
  assert.deepEqual(doc2.fach(), ["Reason", "Failed"]);
});

test("T-W1-call-AC-cancel: Cancel-Klick ruft cancel_call ueber tools/call, no-op ohne gebundene call_id UND vor dem Handshake", () => {
  const docNoCallId = makeFakeDocument();
  const envNoCallId = runOwnScript(docNoCallId);
  envNoCallId.uiReady();
  docNoCallId.cancelButton().click();
  assert.equal(envNoCallId.posted.length, 0, "kein Aufruf ohne call_id (fail-safe)");

  const doc = makeFakeDocument();
  const env = runOwnScript(doc);
  doc.slot("call_id").textContent = "call_1";
  doc.cancelButton().click();
  assert.equal(env.posted.length, 0, "kein Aufruf vor dem Handshake - das ready-Gate traegt auch den Cancel-Pfad (F2)");

  env.uiReady();
  doc.cancelButton().click();

  assert.equal(doc.cancelButton().disabled, true, "Button deaktiviert sich optimistisch");
  const cancelReqs = env.posted.filter((m) => m.params && m.params.name === "cancel_call");
  assert.equal(cancelReqs.length, 1, "genau EIN Versuch (tools/call)");
  assert.deepEqual(crossRealmPlain(cancelReqs[0].params.arguments), { call_id: "call_1" });
});

test("T-W1-call-G2: Cancel-Klick vor dem Handshake deaktiviert den Button NICHT optisch - kein vorgetaeuschter Abbruch ohne tatsaechlichen Versand", () => {
  const doc = makeFakeDocument();
  const env = runOwnScript(doc);
  doc.slot("call_id").textContent = "call_1";

  doc.cancelButton().click();

  assert.equal(env.posted.length, 0, "kein cancel_call vor dem Handshake");
  assert.equal(doc.cancelButton().disabled, false, "Button bleibt aktiv - sendToolCall() lief ins Leere, keine optische Luege ueber einen nie gesendeten Abbruch");
  assert.notEqual(doc.cancelButton().style.display, "none", "Button bleibt sichtbar");

  env.uiReady();
  doc.cancelButton().click();

  assert.equal(doc.cancelButton().disabled, true, "Button deaktiviert sich erst nach bestaetigtem Versand");
  const cancelReqs = env.posted.filter((m) => m.params && m.params.name === "cancel_call");
  assert.equal(cancelReqs.length, 1, "genau EIN tatsaechlicher Versand");
});

test("T-W1-call-AC-wing-static: Wing-Keyframes der Ruhe + reduced-motion + dunkle idle-Auspraegung + byte-identisches WING_PNG (H3)", () => {
  const html = CALL_HTML;
  const keyframes = ["hermesWingDrift", "hermesWingBob"];
  for (const name of keyframes) {
    assert.match(html, new RegExp("@keyframes\\s+" + name + "\\s*\\{"), `Keyframe ${name} vorhanden`);
  }
  assert.match(html, /prefers-reduced-motion/, "reduced-motion-Regel vorhanden");
  assert.match(html, /class="wing wing--dark wing--idle"[^>]*data-wing/, "Wing-Wrapper startet dunkel+idle, ueber data-wing markiert");
  assert.match(html, /\.wing--dark\{background:none\}/, "dunkle Auspraegung: navy Rundmarke neutralisiert (0dca7ce-Regression sonst)");
  assert.ok(html.includes(WING_PNG), "WING_PNG byte-identisch aus wing-image.js eingebettet");
});

test("T-W1-call-AC-hud-phase-locale: im Gespraech steht die Ueberschrift mit hermes/locale=de auf Deutsch, ohne Sprache auf Englisch (T2-02/S5)", () => {
  const doc = makeFakeDocument();
  const env = runOwnScript(doc);
  doc.slot("call_id").textContent = "call_1";

  env.emit({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: {
      _meta: anrufMeta("de"),
      structuredContent: { call_id: "call_1", status: "in_progress", duration_s: 1, last_transcript_lines: [], failure_reason: null },
    },
  });

  assert.equal(doc.querySelector("[data-hud-phase]").textContent, "Hermes spricht gerade.", "DE: HUD-Phase uebersetzt");

  const docEn = makeFakeDocument();
  const envEn = runOwnScript(docEn);
  docEn.slot("call_id").textContent = "call_1";
  envEn.emit({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { call_id: "call_1", status: "in_progress", duration_s: 1, last_transcript_lines: [], failure_reason: null } },
  });
  assert.equal(docEn.querySelector("[data-hud-phase]").textContent, "Hermes is on the call.", "ohne _meta bleibt es bei EN");
});

test("T-W1-call-AC-hud-phase: die Ueberschrift nennt in jedem der 5 Status, was gerade geschieht", () => {
  const doc = makeFakeDocument();
  const env = runOwnScript(doc);
  doc.slot("call_id").textContent = "call_1";

  for (const [status, ueberschrift] of [
    ["dialing", "Hermes is calling."],
    ["in_progress", "Hermes is on the call."],
    ["completed", "The call has ended."],
    ["failed", "Nobody picked up."],
    ["cancelled", "The call was"],
  ]) {
    env.emit({ jsonrpc: "2.0", method: "ui/notifications/tool-result",
      params: { structuredContent: { call_id: "call_1", status, duration_s: 1, last_transcript_lines: [], failure_reason: null } } });
    assert.equal(doc.hudPhase().textContent, ueberschrift, `HUD-Phase bei ${status}`);
  }
});

test("Kriterium 10: die neueste Zeile des Gespraechs steht mit ihrem Sprecher im Fach, der Agent heisst Hermes, die Gegenseite in fr wie in hermes/labels, der Text bleibt woertlich", () => {
  const doc = makeFakeDocument();
  const env = runOwnScript(doc);
  const meta = anrufMeta("fr");
  const melde = (zeilen) =>
    env.emit({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { _meta: meta, structuredContent: { call_id: "call_1", status: "in_progress", duration_s: 1, last_transcript_lines: zeilen, failure_reason: null } },
    });
  const agent = { role: "agent", text: "Guten Tag" };
  melde([agent]);
  assert.deepEqual(doc.fach(), ["Hermes", "Guten Tag"]);
  melde([agent, { role: "counterparty", text: "Hallo <b>da</b>" }]);
  assert.deepEqual(doc.fach(), [meta["hermes/labels"]["Other party"], "Hallo <b>da</b>"]);
});

const werkzeugaufrufe = (env, name) => env.posted.filter(({ method, params }) => method === "tools/call" && params.name === name);
const antworteAuf = (env, { id }, felder) =>
  env.emit({ jsonrpc: "2.0", id, result: { structuredContent: { call_id: "call_1", failure_reason: null, last_transcript_lines: [], ...felder } } });

test("X-6: die Karte spricht von der Anmeldung bis zum Ergebnis nur mit dem Assistenten und oeffnet nie selbst eine Verbindung ins Netz", () => {
  const doc = makeFakeDocument();
  const env = runOwnScript(doc, { mitBruecke: true });
  doc.slot("call_id").textContent = "call_1";

  const [anmeldung] = env.posted;
  assert.equal(anmeldung.method, "ui/initialize");
  env.emit({ jsonrpc: "2.0", id: anmeldung.id, result: {} });
  antworteAuf(env, werkzeugaufrufe(env, "get_call_status")[0], { status: "in_progress", duration_s: 5, last_transcript_lines: [{ role: "agent", text: "hallo" }] });
  assert.deepEqual(doc.fach(), ["Hermes", "hallo"], "der laufende Anruf ist angezeigt");

  env.fireInterval();
  doc.cancelButton().click();
  assert.equal(werkzeugaufrufe(env, "cancel_call").length, 1);
  antworteAuf(env, werkzeugaufrufe(env, "get_call_status")[1], { status: "completed", duration_s: 42 });
  antworteAuf(env, werkzeugaufrufe(env, "get_call_result")[0], { result_summary: "Termin gebucht." });
  assert.deepEqual(doc.fach(), ["Termin gebucht."], "das Ergebnis ist angezeigt");

  assert.deepEqual(env.netzaufrufe, []);
});
