import assert from "node:assert/strict";
import { test } from "node:test";

import { ausKarte } from "../helpers/anrufkarte-quelle.js";

const REIHE_BREIT_PX = 392;
const REIHE_SCHMAL_PX = 256;
const SCHRITTE_JE_SEKUNDE = 1000;
const BILDER_JE_SEKUNDE = 60;
const GENAU_PX = 1;
const GENAU_GRAD = 0.1;
const GENAU_DECKKRAFT = 0.01;
const WEITESTER_WEG_JE_BILD_PX = 6;

const WARTET = { status: "queued", verbunden: false, ausWarteschlange: false };
const WAEHLT = { status: "dialing", verbunden: false, ausWarteschlange: false };
const SPRICHT = { status: "in_progress", verbunden: true, ausWarteschlange: false };
const BEENDET = { status: "completed", verbunden: true, ausWarteschlange: false };
const NICHT_ERREICHT = { status: "failed", verbunden: false, ausWarteschlange: false };

const auf = (wert, stellen) => Number(wert.toFixed(stellen));

function nahe(ist, soll, { toleranz, was }) {
  assert.ok(Math.abs(ist - soll) <= toleranz, `${was}: ${auf(ist, 2)}, erwartet ${soll} (± ${toleranz})`);
}

async function rechnung() {
  return { ziel: await ausKarte("bewegung", "ziel"), sprung: await ausKarte("bewegung", "sprung"), schritt: await ausKarte("bewegung", "schritt") };
}

async function karteIn(stand, breite = REIHE_BREIT_PX) {
  const { ziel, sprung, schritt } = await rechnung();
  let zustand = sprung(ziel(stand, breite));
  return {
    zustand: () => zustand,
    nach(neuerStand, sekunden, jeSekunde = SCHRITTE_JE_SEKUNDE) {
      const dorthin = ziel(neuerStand, breite);
      const folge = [zustand];
      for (let i = 0; i < Math.round(sekunden * jeSekunde); i += 1) {
        zustand = schritt(zustand, dorthin, 1 / jeSekunde);
        folge.push(zustand);
      }
      return folge;
    },
  };
}

for (const { fall, stand, breit, schmal } of [
  { fall: "Solange der echte Stand unbekannt ist, ruht der Flügel links ohne Linie", stand: { status: null, verbunden: false, ausWarteschlange: false }, breit: [0, 0, 0], schmal: [0, 0, 0] },
  { fall: "In der Warteschlange ruht der Flügel links ohne Linie", stand: WARTET, breit: [0, 0, 0], schmal: [0, 0, 0] },
  { fall: "Beim Wählen ist der Flügel bei der Büste, die Linie ist voll", stand: WAEHLT, breit: [260, 209, 0], schmal: [124, 73, 0] },
  { fall: "Im Gespräch ist der Flügel bei der Büste, die Linie ist voll", stand: SPRICHT, breit: [260, 209, 0], schmal: [124, 73, 0] },
  { fall: "Nach dem Gespräch ruht der Flügel links, die Linie bleibt voll", stand: BEENDET, breit: [0, 209, 0], schmal: [0, 73, 0] },
  { fall: "Nimmt niemand ab, hängt der Flügel links, die Linie ist eingezogen", stand: NICHT_ERREICHT, breit: [0, 104.9, -9], schmal: [0, 53.2, -9] },
  { fall: "Nach dem Abbrechen hängt der Flügel links, die Linie ist eingezogen", stand: { status: "cancelled", verbunden: false, ausWarteschlange: false }, breit: [0, 104.9, -9], schmal: [0, 53.2, -9] },
  { fall: "Beim Abbrechen direkt aus der Warteschlange hängt der Flügel links, es gibt keine Linie", stand: { status: "cancelled", verbunden: false, ausWarteschlange: true }, breit: [0, 0, -9], schmal: [0, 0, -9] },
  { fall: "Scheitert der Anruf direkt aus der Warteschlange, hängt der Flügel links, es gibt keine Linie", stand: { status: "failed", verbunden: false, ausWarteschlange: true }, breit: [0, 0, -9], schmal: [0, 0, -9] },
]) {
  test(`Anrufkarte in Ruhe: ${fall}`, async () => {
    const { ziel } = await rechnung();
    const lage = (breite) => {
      const { fluegelPx, liniePx, haengenGrad } = ziel(stand, breite);
      return [fluegelPx, liniePx, haengenGrad].map((wert) => auf(wert, 1));
    };
    assert.deepEqual({ breit: lage(REIHE_BREIT_PX), schmal: lage(REIHE_SCHMAL_PX) }, { breit, schmal }, "Flügel px, Linie px, Hängen in Grad");
  });
}

for (const { fall, von, nach, zeiten } of [
  {
    fall: "Der Hinflug holt 0,18 s aus und dauert 1,1 s, die Linie wächst mit dem Flügel",
    von: WARTET,
    nach: WAEHLT,
    zeiten: [{ s: 0.18, fluegel: 0, linie: 0 }, { s: 0.73, fluegel: 130, linie: 79 }, { s: 1.29, fluegel: 260, linie: 209 }, { s: 3, fluegel: 260, linie: 209 }],
  },
  {
    fall: "Der Rückflug nach dem Gespräch dauert ebenso lang, die Linie bleibt stehen",
    von: SPRICHT,
    nach: BEENDET,
    zeiten: [{ s: 0.18, fluegel: 260, linie: 209 }, { s: 0.73, fluegel: 130, linie: 209 }, { s: 1.29, fluegel: 0, linie: 209 }],
  },
  {
    fall: "Der Rückflug, wenn niemand abnimmt, dauert 1,6 s, die Linie zieht sich mit dem Flügel ein",
    von: WAEHLT,
    nach: NICHT_ERREICHT,
    zeiten: [{ s: 0.18, fluegel: 260, linie: 209 }, { s: 0.58, fluegel: 219.4, linie: 168.4 }, { s: 0.98, fluegel: 130, linie: 104.9 }, { s: 1.79, fluegel: 0, linie: 104.9 }],
  },
]) {
  test(`Flug auf der Anrufkarte: ${fall}`, async () => {
    for (const { s, fluegel, linie } of zeiten) {
      const karte = await karteIn(von);
      const { fluegelPx, liniePx } = karte.nach(nach, s).at(-1);
      nahe(fluegelPx, fluegel, { toleranz: GENAU_PX, was: `Flügel nach ${s} s in px` });
      nahe(liniePx, linie, { toleranz: GENAU_PX, was: `Linie nach ${s} s in px` });
    }
  });
}

for (const { fall, von, mitten, danach, fluegel, linie } of [
  { fall: "Endet der Anruf mitten im Hinflug, kehrt der Flügel von dort um, und die Linie ist am Ende voll", von: WARTET, mitten: WAEHLT, danach: BEENDET, fluegel: 0, linie: 209 },
  { fall: "Scheitert der Anruf mitten im Hinflug, kehrt der Flügel von dort um, und die Linie ist am Ende eingezogen", von: WARTET, mitten: WAEHLT, danach: NICHT_ERREICHT, fluegel: 0, linie: 104.9 },
  { fall: "Geht es mitten im Rückflug wieder ins Gespräch, kehrt der Flügel zur Büste um", von: SPRICHT, mitten: BEENDET, danach: SPRICHT, fluegel: 260, linie: 209 },
  { fall: "Geht es mitten im Hinflug zurück in die Warteschlange, verschwindet die Linie", von: WARTET, mitten: WAEHLT, danach: WARTET, fluegel: 0, linie: 0 },
]) {
  test(`Umkehren auf der Anrufkarte: ${fall}, ohne zu springen`, async () => {
    const karte = await karteIn(von);
    karte.nach(mitten, 0.73, BILDER_JE_SEKUNDE);
    const folge = karte.nach(danach, 4, BILDER_JE_SEKUNDE);
    const groessterSprung = (feld) => Math.max(...folge.slice(1).map((zustand, i) => Math.abs(zustand[feld] - folge[i][feld])));
    nahe(folge[0].fluegelPx, 130, { toleranz: 2 * WEITESTER_WEG_JE_BILD_PX, was: "Testaufbau: Flügel beim Umkehren in px" });
    for (const feld of ["fluegelPx", "liniePx"]) {
      assert.ok(groessterSprung(feld) <= WEITESTER_WEG_JE_BILD_PX, `${feld} springt um ${auf(groessterSprung(feld), 1)} px von einem Bild zum nächsten, erlaubt sind ${WEITESTER_WEG_JE_BILD_PX}`);
    }
    nahe(folge.at(-1).fluegelPx, fluegel, { toleranz: GENAU_PX, was: "Flügel am Ende in px" });
    nahe(folge.at(-1).liniePx, linie, { toleranz: GENAU_PX, was: "Linie am Ende in px" });
  });
}

test("Hebt jemand während des Hinflugs ab, fliegt der Flügel ohne neues Ausholen weiter und kommt zur selben Zeit an", async () => {
  const karte = await karteIn(WARTET);
  karte.nach(WAEHLT, 0.73);
  karte.nach(SPRICHT, 0.56);
  nahe(karte.zustand().fluegelPx, 260, { toleranz: GENAU_PX, was: "Flügel 1,29 s nach dem Losfliegen in px" });
});

for (const { s, neigung, deckkraft } of [
  { s: 0, neigung: 7, deckkraft: 0.5 },
  { s: 0.1, neigung: -0.1, deckkraft: 0.75 },
  { s: 0.2, neigung: -2.9, deckkraft: 0.88 },
  { s: 3, neigung: 0, deckkraft: 1 },
]) {
  test(`Hebt jemand ab, federt die Büste auf: nach ${s} s steht sie bei ${neigung}° und Deckkraft ${deckkraft}`, async () => {
    const karte = await karteIn(WAEHLT);
    const { neigungGrad, deckkraft: gesehen } = karte.nach(SPRICHT, s).at(-1);
    nahe(neigungGrad, neigung, { toleranz: GENAU_GRAD, was: "Neigung in Grad" });
    nahe(gesehen, deckkraft, { toleranz: GENAU_DECKKRAFT, was: "Deckkraft" });
  });
}

for (const { fall, von, nach, neigung, deckkraft } of [
  { fall: "Nimmt niemand ab, bleibt die Büste geneigt und blass", von: WAEHLT, nach: NICHT_ERREICHT, neigung: 7, deckkraft: 0.5 },
  { fall: "Nach dem Gespräch bleibt die Büste aufrecht und kräftig", von: SPRICHT, nach: BEENDET, neigung: 0, deckkraft: 1 },
  { fall: "Bricht ein geführtes Gespräch ab, bleibt die Büste aufrecht und kräftig", von: SPRICHT, nach: { status: "failed", verbunden: true, ausWarteschlange: false }, neigung: 0, deckkraft: 1 },
  { fall: "Folgt auf das Gespräch wieder das Wählen, neigt sich die Büste und wird blass", von: SPRICHT, nach: WAEHLT, neigung: 7, deckkraft: 0.5 },
]) {
  test(`Büste auf der Anrufkarte: ${fall}`, async () => {
    const karte = await karteIn(von);
    const { neigungGrad, deckkraft: gesehen } = karte.nach(nach, 3).at(-1);
    nahe(neigungGrad, neigung, { toleranz: GENAU_GRAD, was: "Neigung in Grad" });
    nahe(gesehen, deckkraft, { toleranz: GENAU_DECKKRAFT, was: "Deckkraft" });
  });
}
