import assert from "node:assert/strict";
import { test } from "node:test";
import { alsGlobal, fingerabdruck, fluegelBrowser } from "../helpers/fluegel-browser.js";
import { EINGEFRORENE_ZEICHNUNGEN, KARTE_PX, KURZE_FOLGE, zeichnungAufnehmen, zeichnungsfaelle } from "../helpers/fluegel-zeichnungen.js";

const MODUL = "src/ui/widgets/gemeinsam/fluegel-animation.ts";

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
const modul = await import("../../src/ui/widgets/gemeinsam/fluegel-animation.ts").catch(() => ({}));
for (const name of fallen) delete globalThis[name];

function aufzeichnen(fall) {
  assert.equal(typeof modul.mount, "function", `${MODUL} stellt mount(host, opts) bereit, die Flügel-Animation der Widgets`);
  return zeichnungAufnehmen(fall, (fenster) => ({ mount: modul.mount, zuruecksetzen: alsGlobal(fenster) }));
}

test("Laden: das Modul der Flügel-Animation greift beim Importieren weder auf window noch auf document zu", () => {
  assert.equal(typeof modul.mount, "function", `${MODUL} stellt mount(host, opts) bereit`);
  assert.deepEqual(zugriffeBeimLaden, [], "ein Modul unter gemeinsam/ tut beim Laden nichts");
});

for (const fall of zeichnungsfaelle()) {
  test(`Zeichnung: ${fall.name} zeichnet Bild für Bild wie die bisherige Engine`, () => {
    assert.deepEqual(
      aufzeichnen(fall),
      EINGEFRORENE_ZEICHNUNGEN.get(fall.name),
      "Anzahl der Bilder und Canvas-Aufrufe je Bild gleichen den eingefrorenen Werten der Engine am Stand cad3e1536",
    );
  });
}

test("Zeichnung: mit der Option gold liegt über jedem Bild genau eine Goldschicht wie bisher", () => {
  const GOLD_FOLGE = [13, "59733f379bec8746bd5c625832b5bfe0720f1ffb1504d7b4d3cfc3481069c036"];
  assert.deepEqual(
    aufzeichnen({ optionen: { status: "working", gold: true, size: KARTE_PX }, bilder: KURZE_FOLGE }),
    GOLD_FOLGE,
    "mit gold: true gleicht die Zeichnung der bisherigen Engine mit eingeschaltetem Gold",
  );
});

const BILD_BREITE_GELADEN_PX = 200;
const BILD_HOEHE_GELADEN_PX = 400;

function wartendesBild({ complete, naturalWidth }) {
  const rueckrufe = [];
  return {
    complete,
    naturalWidth,
    naturalHeight: 0,
    addEventListener(typ, rueckruf) {
      rueckrufe.push([typ, rueckruf]);
    },
    ladeFertig() {
      this.complete = true;
      this.naturalWidth = BILD_BREITE_GELADEN_PX;
      this.naturalHeight = BILD_HOEHE_GELADEN_PX;
      for (const [typ, rueckruf] of rueckrufe) if (typ === "load") rueckruf();
    },
    wartetAufLoad: () => rueckrufe.some(([typ]) => typ === "load"),
  };
}

function mitFertigemBild(optionen) {
  const browser = fluegelBrowser();
  const zuruecksetzen = alsGlobal(browser.fenster);
  try {
    modul.mount(browser.host, { image: browser.bild, ...optionen });
    return [browser.bisher(), ...browser.bilder(KURZE_FOLGE)];
  } finally {
    zuruecksetzen();
  }
}

for (const anfang of [
  { name: "complete, aber noch ohne Breite", complete: true, naturalWidth: 0 },
  { name: "mit Breite, aber noch nicht complete", complete: false, naturalWidth: BILD_BREITE_GELADEN_PX },
]) {
  test(`Laden: ein übergebenes Bild ${anfang.name} wird erst nach load gezeichnet, dann wie ein fertiges Bild`, () => {
    assert.equal(typeof modul.mount, "function", `${MODUL} stellt mount(host, opts) bereit`);
    const optionen = { status: "working", size: KARTE_PX };
    const browser = fluegelBrowser();
    const bild = wartendesBild(anfang);
    const zuruecksetzen = alsGlobal(browser.fenster);
    let folge;
    try {
      modul.mount(browser.host, { image: bild, ...optionen });
      const vorLoad = browser.bisher();
      assert.ok(!vorLoad.includes("drawImage"), "vor load zeichnet die Animation nichts aus dem Bild aufs Canvas");
      assert.equal(browser.laeuft(), false, "vor load fordert die Animation kein Animationsbild an");
      assert.deepEqual(browser.bilder(KURZE_FOLGE), [], "vor load gibt es kein Animationsbild");
      assert.equal(bild.wartetAufLoad(), true, "die Animation meldet sich am Bild für das Ereignis load an");
      bild.ladeFertig();
      const nachLoad = browser.bisher();
      folge = [[vorLoad, nachLoad].filter(Boolean).join("|"), ...browser.bilder(KURZE_FOLGE)];
    } finally {
      zuruecksetzen();
    }
    assert.equal(
      fingerabdruck(folge),
      fingerabdruck(mitFertigemBild(optionen)),
      "nach load gleicht die Zeichnung der eines Mounts mit von Anfang an fertigem Bild",
    );
  });
}
