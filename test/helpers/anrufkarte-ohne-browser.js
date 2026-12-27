import vm from "node:vm";

const WERKZEUGERGEBNIS = "ui/notifications/tool-result";

function kartenKnoten() {
  return {
    className: "",
    textContent: "",
    style: {},
    firstChild: null,
    appendChild: (kind) => kind,
    removeChild: (kind) => kind,
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
  };
}

export function anrufkarteOhneBrowser(kartenSkript) {
  const elemente = new Map();
  const hole = (auswahl) => {
    if (!elemente.has(auswahl)) elemente.set(auswahl, kartenKnoten());
    return elemente.get(auswahl);
  };
  const hoerer = [];
  const fenster = {
    document: { documentElement: { lang: "" }, querySelector: hole, querySelectorAll: () => [], createElement: kartenKnoten },
    parent: { postMessage() {} },
    addEventListener: (art, rueckruf) => {
      if (art === "message") hoerer.push(rueckruf);
    },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
  };
  fenster.window = fenster;
  vm.runInContext(kartenSkript, vm.createContext(fenster));
  const melde = (status) => {
    for (const rueckruf of hoerer) rueckruf({ data: { method: WERKZEUGERGEBNIS, params: { structuredContent: { call_id: "c1", status } } } });
  };
  return { melde, hole };
}
