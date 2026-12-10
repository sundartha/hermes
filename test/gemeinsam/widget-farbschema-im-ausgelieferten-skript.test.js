import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { BIND_SCRIPT, INIT_ID, METHOD_HOST_CONTEXT_CHANGED } from "../../src/ui/widget-bind.js";

const INITIALIZED = "ui/notifications/initialized";
const SIZE_CHANGED = "ui/notifications/size-changed";

function makeThemeDoc() {
  return { documentElement: { style: { colorScheme: "" } }, body: { scrollWidth: 735, scrollHeight: 492 } };
}

const initAntwort = (result) => ({ jsonrpc: "2.0", id: INIT_ID, result });
const kontextWechsel = (params) => ({ jsonrpc: "2.0", method: METHOD_HOST_CONTEXT_CHANGED, params });
const methoden = (root) => root.posted.map((message) => message.method);

function handschlagVollstaendig(root, fall) {
  assert.ok(methoden(root).includes(INITIALIZED), `${fall}: ui/notifications/initialized wird geschickt`);
  assert.ok(methoden(root).includes(SIZE_CHANGED), `${fall}: eine Größenmeldung wird geschickt`);
}

function skriptInhalt(skriptTag) {
  return skriptTag.replace(/^<script>\n/, "").replace(/\n<\/script>$/, "");
}

function starteAusgeliefertesSkript(doc) {
  const empfaenger = [];
  const fenster = {
    document: doc,
    posted: [],
    addEventListener(art, empfang) {
      if (art === "message") empfaenger.push(empfang);
    },
  };
  fenster.parent = { postMessage: (message) => fenster.posted.push(message) };
  vm.runInNewContext(skriptInhalt(BIND_SCRIPT), { window: fenster });
  const sende = (data) => empfaenger.forEach((empfang) => empfang({ data }));
  return { fenster, sende };
}

test("Das ausgelieferte Skript übernimmt theme aus ui/initialize und aus host-context-changed als Farbschema", () => {
  const doc = makeThemeDoc();
  const { fenster, sende } = starteAusgeliefertesSkript(doc);
  sende(initAntwort({ hostContext: { theme: "light" } }));
  assert.equal(doc.documentElement.style.colorScheme, "light", "theme light aus ui/initialize setzt im ausgelieferten Skript das Farbschema light");
  handschlagVollstaendig(fenster, "ausgeliefertes Skript");
  sende(kontextWechsel({ theme: "dark" }));
  assert.equal(doc.documentElement.style.colorScheme, "dark", "host-context-changed mit theme dark setzt im ausgelieferten Skript das Farbschema dark");
  sende(kontextWechsel({ theme: "blue" }));
  assert.equal(doc.documentElement.style.colorScheme, "dark", "host-context-changed mit theme blue lässt im ausgelieferten Skript dark stehen");
});
