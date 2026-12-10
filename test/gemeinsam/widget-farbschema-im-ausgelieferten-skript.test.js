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
const AKTIVER_MUTANT = "__STRYKER_ACTIVE_MUTANT__";

const mutationslaufImSkript = {
  stryMutAct_9fa48: (kennung) => process.env[AKTIVER_MUTANT] === kennung,
  stryCov_9fa48() {},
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
  return { documentElement: { style: { colorScheme: "" } }, body: { scrollWidth: 735, scrollHeight: 492 } };
}

const initAntwort = (result) => ({ jsonrpc: "2.0", id: INIT_ID, result });
const kontextWechsel = (params) => ({ jsonrpc: "2.0", method: HOST_CONTEXT_CHANGED, params });
const methoden = (fenster) => fenster.posted.map((message) => message.method);

function handschlagVollstaendig(fenster, fall) {
  assert.ok(methoden(fenster).includes(INITIALIZED), `${fall}: ui/notifications/initialized wird geschickt`);
  assert.ok(methoden(fenster).includes(SIZE_CHANGED), `${fall}: eine Größenmeldung wird geschickt`);
}

function starteAusgeliefertesSkript(skript, doc) {
  const empfaenger = [];
  const fenster = {
    document: doc,
    posted: [],
    addEventListener(art, empfang) {
      if (art === "message") empfaenger.push(empfang);
    },
  };
  fenster.parent = { postMessage: (message) => fenster.posted.push(message) };
  vm.runInNewContext(skript, { window: fenster, ...mutationslaufImSkript });
  const sende = (data) => empfaenger.forEach((empfang) => empfang({ data }));
  return { fenster, sende };
}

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
