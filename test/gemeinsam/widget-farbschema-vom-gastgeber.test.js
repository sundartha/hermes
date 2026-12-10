import { test } from "node:test";
import assert from "node:assert/strict";
import { handleHostMessage, INIT_ID, METHOD_HOST_CONTEXT_CHANGED } from "../../src/ui/widget-bind.js";

const INITIALIZED = "ui/notifications/initialized";
const SIZE_CHANGED = "ui/notifications/size-changed";

function makeDoc() {
  return { documentElement: { style: { colorScheme: "" } }, body: { scrollWidth: 735, scrollHeight: 492 } };
}

function makeRoot(doc) {
  const root = {
    document: doc,
    posted: [],
    parent: { postMessage: (message) => root.posted.push(message) },
  };
  return root;
}

const initAntwort = (result) => ({ jsonrpc: "2.0", id: INIT_ID, result });
const kontextWechsel = (params) => ({ jsonrpc: "2.0", method: METHOD_HOST_CONTEXT_CHANGED, params });
const methoden = (root) => root.posted.map((message) => message.method);

function handschlagVollstaendig(root, fall) {
  assert.ok(methoden(root).includes(INITIALIZED), `${fall}: ui/notifications/initialized wird geschickt`);
  assert.ok(methoden(root).includes(SIZE_CHANGED), `${fall}: eine Größenmeldung wird geschickt`);
}

const GUELTIGE_THEMES = [
  { theme: "dark", farbschema: "dark" },
  { theme: "light", farbschema: "light" },
];

test("Antwort auf ui/initialize mit theme light oder dark setzt das Farbschema des Dokuments auf diesen Wert", () => {
  for (const { theme, farbschema } of GUELTIGE_THEMES) {
    const doc = makeDoc();
    const root = makeRoot(doc);
    handleHostMessage(root, doc, initAntwort({ hostContext: { theme } }));
    assert.equal(doc.documentElement.style.colorScheme, farbschema, `theme ${theme} ergibt das Farbschema ${farbschema}`);
    handschlagVollstaendig(root, `theme ${theme}`);
  }
  const ohneWurzel = { body: { scrollWidth: 735, scrollHeight: 492 } };
  const rootOhneWurzel = makeRoot(ohneWurzel);
  assert.doesNotThrow(() => handleHostMessage(rootOhneWurzel, ohneWurzel, initAntwort({ hostContext: { theme: "dark" } })));
  handschlagVollstaendig(rootOhneWurzel, "Dokument ohne documentElement");
});

test("Ein Fehler beim Setzen des Farbschemas verhindert weder initialized noch die Größenmeldung", () => {
  const doc = makeDoc();
  Object.defineProperty(doc.documentElement, "style", {
    get() {
      throw new Error("style nicht verfügbar");
    },
  });
  const root = makeRoot(doc);
  assert.doesNotThrow(() => handleHostMessage(root, doc, initAntwort({ hostContext: { theme: "dark" } })));
  handschlagVollstaendig(root, "style wirft");
  const docMitSetzer = makeDoc();
  docMitSetzer.documentElement.style = {
    get colorScheme() {
      return "";
    },
    set colorScheme(wert) {
      throw new Error("colorScheme nicht setzbar: " + wert);
    },
  };
  const rootMitSetzer = makeRoot(docMitSetzer);
  assert.doesNotThrow(() => handleHostMessage(rootMitSetzer, docMitSetzer, initAntwort({ hostContext: { theme: "light" } })));
  handschlagVollstaendig(rootMitSetzer, "Setzen wirft");
  const docNachFehler = makeDoc();
  const rootNachFehler = makeRoot(docNachFehler);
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
  for (const { fall, result } of UNGUELTIGE_KONTEXTE) {
    const doc = makeDoc();
    const root = makeRoot(doc);
    handleHostMessage(root, doc, initAntwort(result));
    assert.equal(doc.documentElement.style.colorScheme, "", `${fall}: das Dokument erklärt kein Farbschema`);
    handschlagVollstaendig(root, fall);
    const rueckgabe = handleHostMessage(root, doc, kontextWechsel({ theme: "dark" }));
    assert.equal(rueckgabe, false, `${fall}: host-context-changed gibt false zurück`);
    assert.equal(doc.documentElement.style.colorScheme, "dark", `${fall}: ein später gemeldetes theme dark setzt das Farbschema dark`);
  }
});

test("host-context-changed mit ungültigem theme lässt das vorige Farbschema stehen, ein gültiges wechselt es", () => {
  const doc = makeDoc();
  const root = makeRoot(doc);
  handleHostMessage(root, doc, initAntwort({ hostContext: { theme: "dark" } }));
  assert.equal(doc.documentElement.style.colorScheme, "dark", "theme dark aus ui/initialize setzt das Farbschema dark");
  for (const params of [{ theme: "blue" }, { theme: 5 }, { theme: null }, {}, null, { theme: "light dark" }]) {
    assert.equal(handleHostMessage(root, doc, kontextWechsel(params)), false);
    assert.equal(doc.documentElement.style.colorScheme, "dark", `host-context-changed mit ${JSON.stringify(params)} lässt dark stehen`);
  }
  handleHostMessage(root, doc, kontextWechsel({ theme: "light" }));
  assert.equal(doc.documentElement.style.colorScheme, "light", "host-context-changed mit theme light wechselt auf light");
  handleHostMessage(root, doc, kontextWechsel({ theme: "dark", locale: "de-DE" }));
  assert.equal(doc.documentElement.style.colorScheme, "dark", "host-context-changed mit theme dark wechselt zurück auf dark");
});
