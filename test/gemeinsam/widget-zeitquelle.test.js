import assert from "node:assert/strict";
import { test } from "node:test";

const MODUL = "src/ui/widgets/gemeinsam/zeitquelle.ts";
const MILLISEKUNDEN_JE_SEKUNDE = 1000;
const STAND_PERFORMANCE_MS = 1234.5;
const STAND_DATE_NOW_MS = 987654321;
const FRIST_MS = 3000;
const KENNUNG_DES_BROWSERS = 4711;
const ZUSATZ_ARGUMENT = "weitergereicht";

async function ausModul(name) {
  const modul = await import("../../src/ui/widgets/gemeinsam/zeitquelle.ts").catch(() => ({}));
  assert.notEqual(modul[name], undefined, `${MODUL} stellt ${name} bereit, die Zeitquelle der Widgets`);
  return modul[name];
}

function mitGlobalen(ersatz, ablauf) {
  const vorher = Object.keys(ersatz).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  try {
    for (const [name, wert] of Object.entries(ersatz))
      Object.defineProperty(globalThis, name, { value: wert, configurable: true, writable: true });
    return ablauf();
  } finally {
    for (const [name, beschreibung] of vorher) {
      if (beschreibung) Object.defineProperty(globalThis, name, beschreibung);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
}

function dateMitStand(stand) {
  return { now: () => stand };
}

test("Widget-Zeitquelle: MS_PER_SECOND ist 1000", async () => {
  assert.equal(await ausModul("MS_PER_SECOND"), MILLISEKUNDEN_JE_SEKUNDE, "eine Sekunde hat 1000 Millisekunden");
});

const UHR_FAELLE = [
  {
    name: "mit performance liefert jetztMs den Wert von performance.now",
    globale: { performance: { now: () => STAND_PERFORMANCE_MS }, Date: dateMitStand(STAND_DATE_NOW_MS) },
    erwartet: STAND_PERFORMANCE_MS,
  },
  {
    name: "ohne performance liefert jetztMs den Wert von Date.now",
    globale: { performance: undefined, Date: dateMitStand(STAND_DATE_NOW_MS) },
    erwartet: STAND_DATE_NOW_MS,
  },
  {
    name: "performance ohne now liefert den Wert von Date.now",
    globale: { performance: {}, Date: dateMitStand(STAND_DATE_NOW_MS) },
    erwartet: STAND_DATE_NOW_MS,
  },
];

for (const fall of UHR_FAELLE)
  test(`Widget-Zeitquelle: ${fall.name}`, async () => {
    const jetztMs = await ausModul("jetztMs");
    const ist = mitGlobalen(fall.globale, () => jetztMs());
    assert.equal(ist, fall.erwartet, `jetztMs liest die Uhr beim Aufruf: erwartet ${fall.erwartet}`);
  });

function aufzeichnenderWecker() {
  const aufrufe = [];
  const wecker = (...argumente) => {
    aufrufe.push(argumente);
    return KENNUNG_DES_BROWSERS;
  };
  return { aufrufe, wecker };
}

const STELLEN = [
  { funktion: "stelleWecker", global: "setTimeout" },
  { funktion: "stelleTakt", global: "setInterval" },
];

for (const { funktion, global } of STELLEN)
  test(`Widget-Zeitquelle: ${funktion} reicht Rückruf, Frist und weitere Argumente an ${global} durch und liefert dessen Kennung`, async () => {
    const stelle = await ausModul(funktion);
    const { aufrufe, wecker } = aufzeichnenderWecker();
    const rueckruf = () => {};
    const kennung = mitGlobalen({ [global]: wecker }, () => stelle(rueckruf, FRIST_MS, ZUSATZ_ARGUMENT));
    assert.deepEqual(aufrufe, [[rueckruf, FRIST_MS, ZUSATZ_ARGUMENT]], `${funktion} ruft ${global} genau einmal unverändert`);
    assert.equal(kennung, KENNUNG_DES_BROWSERS, `${funktion} liefert die Rückgabe von ${global}`);
  });

const LOESCHEN = [
  { funktion: "loescheWecker", global: "clearTimeout" },
  { funktion: "loescheTakt", global: "clearInterval" },
];

for (const { funktion, global } of LOESCHEN)
  test(`Widget-Zeitquelle: ${funktion} reicht die Kennung an ${global} durch und liefert dessen Rückgabe`, async () => {
    const loesche = await ausModul(funktion);
    const { aufrufe, wecker } = aufzeichnenderWecker();
    const rueckgabe = mitGlobalen({ [global]: wecker }, () => loesche(KENNUNG_DES_BROWSERS));
    assert.deepEqual(aufrufe, [[KENNUNG_DES_BROWSERS]], `${funktion} ruft ${global} genau einmal mit der Kennung`);
    assert.equal(rueckgabe, KENNUNG_DES_BROWSERS, `${funktion} liefert die Rückgabe von ${global}`);
  });
