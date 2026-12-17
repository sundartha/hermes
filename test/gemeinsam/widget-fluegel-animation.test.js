import assert from "node:assert/strict";
import { test } from "node:test";
import { alsGlobal, fingerabdruck, fluegelBrowser } from "../helpers/fluegel-browser.js";

const MODUL = "src/ui/widgets/gemeinsam/fluegel-animation.ts";
const KARTE_PX = 112;
const ANRUFLISTE_PX = 48;
const AGENT_STATUS_PX = 86;
const BILDRATE_RUHEND = 24;
const ZWEI_SEKUNDEN_IN_BILDERN = 50;
const KURZE_FOLGE = 12;
const BIS_MITTEN_IM_SCHLAG = 10;
const REDUZIERT_NACH_DEM_WECHSEL = 3;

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

const STATUS = ["idle", "connecting", "working", "success", "error"];
const PRESETS = ["classic", "olympian", undefined];

function faelle() {
  const liste = [];
  for (const status of STATUS) {
    for (const preset of PRESETS) {
      liste.push({
        name: `${status}, Preset ${preset ?? "ohne Angabe"}`,
        optionen: { status, preset, size: KARTE_PX },
        bilder: ZWEI_SEKUNDEN_IN_BILDERN,
      });
    }
  }
  for (const status of STATUS) {
    liste.push({
      name: `${status}, reduzierte Bewegung`,
      optionen: { status, size: KARTE_PX },
      browser: { reduziert: true },
      bilder: ZWEI_SEKUNDEN_IN_BILDERN,
    });
  }
  liste.push(
    {
      name: "reduzierte Bewegung, Wechsel working zu success",
      optionen: { status: "working", size: KARTE_PX },
      browser: { reduziert: true },
      bilder: REDUZIERT_NACH_DEM_WECHSEL,
      wechsel: "success",
      bilderDanach: REDUZIERT_NACH_DEM_WECHSEL,
    },
    {
      name: "Wechsel working zu success mitten im Schlag",
      optionen: { status: "working", size: KARTE_PX },
      bilder: BIS_MITTEN_IM_SCHLAG,
      wechsel: "success",
      bilderDanach: ZWEI_SEKUNDEN_IN_BILDERN,
    },
    {
      name: "Wechsel connecting zu error",
      optionen: { status: "connecting", preset: "olympian", size: KARTE_PX },
      bilder: BIS_MITTEN_IM_SCHLAG,
      wechsel: "error",
      bilderDanach: ZWEI_SEKUNDEN_IN_BILDERN,
    },
    {
      name: "Anrufliste: 48 px, Bildrate 24, ruhend",
      optionen: { status: "idle", size: ANRUFLISTE_PX, fpsCap: BILDRATE_RUHEND },
      bilder: ZWEI_SEKUNDEN_IN_BILDERN,
    },
    {
      name: "Agent-Status: 86 px, Bildrate 24, ruhend",
      optionen: { status: "idle", size: AGENT_STATUS_PX, fpsCap: BILDRATE_RUHEND },
      bilder: ZWEI_SEKUNDEN_IN_BILDERN,
    },
    {
      name: "doppelte Pixeldichte, working",
      optionen: { status: "working", size: KARTE_PX },
      browser: { pixelDichte: 2 },
      bilder: KURZE_FOLGE,
    },
    { name: "ohne Größe und Status", optionen: {}, bilder: KURZE_FOLGE },
  );
  return liste;
}

const EINGEFROREN = new Map([
  ["idle, Preset classic", [51, "302c24672c816b916d7d3731dcd8cb39d3d917539fccc51f0986c3987b23921e"]],
  ["idle, Preset olympian", [51, "302c24672c816b916d7d3731dcd8cb39d3d917539fccc51f0986c3987b23921e"]],
  ["idle, Preset ohne Angabe", [51, "302c24672c816b916d7d3731dcd8cb39d3d917539fccc51f0986c3987b23921e"]],
  ["connecting, Preset classic", [51, "3afc129885db598d1d916716e1e7b416b9e0c356276f179b19101d2d86f2c5e3"]],
  ["connecting, Preset olympian", [51, "3afc129885db598d1d916716e1e7b416b9e0c356276f179b19101d2d86f2c5e3"]],
  ["connecting, Preset ohne Angabe", [51, "3afc129885db598d1d916716e1e7b416b9e0c356276f179b19101d2d86f2c5e3"]],
  ["working, Preset classic", [51, "934233548f8b13ad3e75e16f54be59f388fc7ce493b2db1b94c6ebd680268ddc"]],
  ["working, Preset olympian", [51, "5ac70e57991f2dfa29bb265262c0710d67a4927c5959c6df8c05017b57e2e008"]],
  ["working, Preset ohne Angabe", [51, "934233548f8b13ad3e75e16f54be59f388fc7ce493b2db1b94c6ebd680268ddc"]],
  ["success, Preset classic", [16, "ef805f49f85ff8dce0dc80cdf175a0692a553fdf8032372e971e46ec8ab6d33b"]],
  ["success, Preset olympian", [16, "ef805f49f85ff8dce0dc80cdf175a0692a553fdf8032372e971e46ec8ab6d33b"]],
  ["success, Preset ohne Angabe", [16, "ef805f49f85ff8dce0dc80cdf175a0692a553fdf8032372e971e46ec8ab6d33b"]],
  ["error, Preset classic", [13, "1a3d94dc62bb3d78729720c54f8bc066ee913e9b7197502c233ba096b0eab057"]],
  ["error, Preset olympian", [13, "1a3d94dc62bb3d78729720c54f8bc066ee913e9b7197502c233ba096b0eab057"]],
  ["error, Preset ohne Angabe", [13, "1a3d94dc62bb3d78729720c54f8bc066ee913e9b7197502c233ba096b0eab057"]],
  ["idle, reduzierte Bewegung", [1, "0d4e9d27467fae9bb123b7684d763ed27a06db8b5c3dcaaf78c7a8d0a3d2af81"]],
  ["connecting, reduzierte Bewegung", [1, "0d4e9d27467fae9bb123b7684d763ed27a06db8b5c3dcaaf78c7a8d0a3d2af81"]],
  ["working, reduzierte Bewegung", [1, "0d4e9d27467fae9bb123b7684d763ed27a06db8b5c3dcaaf78c7a8d0a3d2af81"]],
  ["success, reduzierte Bewegung", [1, "0d4e9d27467fae9bb123b7684d763ed27a06db8b5c3dcaaf78c7a8d0a3d2af81"]],
  ["error, reduzierte Bewegung", [1, "0d4e9d27467fae9bb123b7684d763ed27a06db8b5c3dcaaf78c7a8d0a3d2af81"]],
  ["reduzierte Bewegung, Wechsel working zu success", [2, "8ef58116e6316af9d99f9d4c54745ada578119ace8aa5d57abe0cfdde731fe12"]],
  ["Wechsel working zu success mitten im Schlag", [27, "2a8596f99f9d5608e90230ac83e824f15c079c1f63a6362b51174f347625edb4"]],
  ["Wechsel connecting zu error", [24, "e208e494ba50cabb9e7cc83710d69b813c1486ec9892d73ae686f754a011ad86"]],
  ["Anrufliste: 48 px, Bildrate 24, ruhend", [51, "00150bd6d14ceb3a51d5825050f3ceebe405aece4029d5eb917df14763c9e028"]],
  ["Agent-Status: 86 px, Bildrate 24, ruhend", [51, "b56ec9a56f6ebc5d35ca3f05634afe919138720216f1eb4362c542a56a0e4217"]],
  ["doppelte Pixeldichte, working", [13, "7cd9a9d6e1cfc582fb22a085a8309b5fc197747e1884f9708f610bd5876b94ce"]],
  ["ohne Größe und Status", [13, "6c477106b3b0d0c08756efd775e4b4ed62bc64f8d9f5c063c51c63a59692bfcc"]],
]);

function aufzeichnen(fall) {
  assert.equal(typeof modul.mount, "function", `${MODUL} stellt mount(host, opts) bereit, die Flügel-Animation der Widgets`);
  const browser = fluegelBrowser(fall.browser);
  const zuruecksetzen = alsGlobal(browser.fenster);
  try {
    const griff = modul.mount(browser.host, { image: browser.bild, ...fall.optionen });
    const folge = [browser.bisher(), ...browser.bilder(fall.bilder)];
    if (fall.wechsel) {
      griff.setStatus(fall.wechsel);
      folge.push(browser.bisher(), ...browser.bilder(fall.bilderDanach));
    }
    return [folge.length, fingerabdruck(folge)];
  } finally {
    zuruecksetzen();
  }
}

test("Laden: das Modul der Flügel-Animation greift beim Importieren weder auf window noch auf document zu", () => {
  assert.equal(typeof modul.mount, "function", `${MODUL} stellt mount(host, opts) bereit`);
  assert.deepEqual(zugriffeBeimLaden, [], "ein Modul unter gemeinsam/ tut beim Laden nichts");
});

for (const fall of faelle()) {
  test(`Zeichnung: ${fall.name} zeichnet Bild für Bild wie die bisherige Engine`, () => {
    assert.deepEqual(
      aufzeichnen(fall),
      EINGEFROREN.get(fall.name),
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
