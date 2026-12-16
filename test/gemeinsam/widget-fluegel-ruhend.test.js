import assert from "node:assert/strict";
import { test } from "node:test";

const MODUL = "src/ui/widgets/gemeinsam/fluegel-ruhend.ts";
const GROESSE_OHNE_ANGABE_PX = 86;
const GROESSE_ANRUFLISTE_PX = 48;
const BILDRATE = 24;
const BILD_SRC = "data:image/png;base64,x";

const zugriffeBeimLaden = [];
const fallen = ["window", "document"].map((name) => {
  Object.defineProperty(globalThis, name, {
    configurable: true,
    get() {
      zugriffeBeimLaden.push(name);
      return undefined;
    },
  });
  return name;
});
const modul = await import("../../src/ui/widgets/gemeinsam/fluegel-ruhend.ts").catch(() => ({}));
for (const name of fallen) delete globalThis[name];

function einsetzen() {
  const funktionen = Object.values(modul).filter((wert) => typeof wert === "function");
  assert.equal(funktionen.length, 1, `${MODUL} stellt genau eine Funktion bereit, die den Flügel ruhend einsetzt`);
  return funktionen[0];
}

function seite({ mitEngine = true, mountWirft = false, host, bild, fluegel } = {}) {
  const aufrufe = [];
  const fenster = {};
  if (mitEngine) {
    fenster.HermesWingCanvas = {
      mount(ziel, optionen) {
        aufrufe.push({ ziel, optionen });
        if (mountWirft) throw new Error("kein 2D-Context");
      },
    };
  }
  const antworten = { "[data-wing-canvas]": host, ".wing img": bild, ".wing": fluegel };
  const dokument = { querySelector: (auswahl) => antworten[auswahl] ?? null };
  return { fenster, dokument, aufrufe };
}

function vollstaendig(host = { dataset: {} }) {
  return { host, bild: { style: {}, src: BILD_SRC }, fluegel: { style: {} } };
}

test("Laden: das Modul des ruhenden Flügels greift beim Importieren weder auf window noch auf document zu", () => {
  einsetzen();
  assert.deepEqual(zugriffeBeimLaden, [], "ein Modul unter gemeinsam/ tut beim Laden nichts");
});

test("Ruhend: ohne Größenangabe setzt es den Flügel mit 86 px, Bildrate 24 und Status idle ein und blendet .wing aus", () => {
  const teile = vollstaendig();
  const { fenster, dokument, aufrufe } = seite(teile);
  einsetzen()(fenster, dokument);
  assert.equal(aufrufe.length, 1, "genau ein Aufruf von HermesWingCanvas.mount");
  assert.equal(aufrufe[0].ziel, teile.host, "eingesetzt wird in den Host [data-wing-canvas]");
  assert.deepEqual(
    aufrufe[0].optionen,
    { size: GROESSE_OHNE_ANGABE_PX, fpsCap: BILDRATE, status: "idle", src: BILD_SRC },
    "genau die vier Optionen fpsCap, size, src, status",
  );
  assert.equal(teile.fluegel.style.display, "none", ".wing wird nach dem Einsetzen ausgeblendet");
});

test("Ruhend: data-wing-size 48 setzt den Flügel der Anrufliste mit 48 px ein", () => {
  const teile = vollstaendig({ dataset: { wingSize: String(GROESSE_ANRUFLISTE_PX) } });
  const { fenster, dokument, aufrufe } = seite(teile);
  einsetzen()(fenster, dokument);
  assert.equal(aufrufe[0]?.optionen.size, GROESSE_ANRUFLISTE_PX, "Größe aus data-wing-size");
});

test("Ruhend: ohne Engine im Fenster geschieht nichts und nichts wirft", () => {
  const teile = vollstaendig();
  const { fenster, dokument } = seite({ ...teile, mitEngine: false });
  const ruhend = einsetzen();
  assert.doesNotThrow(() => ruhend(fenster, dokument));
  assert.equal(teile.fluegel.style.display, undefined, ".wing bleibt sichtbar");
});

test("Ruhend: ohne Host [data-wing-canvas] wird nicht eingesetzt", () => {
  const { bild, fluegel } = vollstaendig();
  const { fenster, dokument, aufrufe } = seite({ bild, fluegel });
  einsetzen()(fenster, dokument);
  assert.equal(aufrufe.length, 0, "kein mount ohne Host");
  assert.equal(fluegel.style.display, undefined, ".wing bleibt sichtbar");
});

test("Ruhend: ohne Bild .wing img wird nicht eingesetzt", () => {
  const { host, fluegel } = vollstaendig();
  const { fenster, dokument, aufrufe } = seite({ host, fluegel });
  einsetzen()(fenster, dokument);
  assert.equal(aufrufe.length, 0, "kein mount ohne Flügelbild");
});

test("Ruhend: wirft mount, wird der Fehler geschluckt und .wing bleibt sichtbar", () => {
  const teile = vollstaendig();
  const { fenster, dokument, aufrufe } = seite({ ...teile, mountWirft: true });
  const ruhend = einsetzen();
  assert.doesNotThrow(() => ruhend(fenster, dokument));
  assert.equal(aufrufe.length, 1, "mount wurde versucht");
  assert.equal(teile.fluegel.style.display, undefined, ".wing bleibt sichtbar");
});
