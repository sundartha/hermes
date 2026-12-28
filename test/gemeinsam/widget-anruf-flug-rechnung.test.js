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
const WEITESTE_DREHUNG_JE_BILD_GRAD = 2;
const BILDER_NACH_DEM_UMKEHREN = 9;
const HALTUNG_GENAU = { flap: 0.03, bend: 0.03, compression: 0.03, tipLag: 0.03, hoehePx: 0.15, drehungGrad: 0.3 };
const STRECKUNG_GENAU = 0.002;

const WARTET = { status: "queued", verbunden: false, ausWarteschlange: false };
const WAEHLT = { status: "dialing", verbunden: false, ausWarteschlange: false };
const SPRICHT = { status: "in_progress", verbunden: true, ausWarteschlange: false };
const BEENDET = { status: "completed", verbunden: true, ausWarteschlange: false };
const NICHT_ERREICHT = { status: "failed", verbunden: false, ausWarteschlange: false };

const auf = (wert, stellen) => Number(wert.toFixed(stellen));

function nahe(ist, soll, { toleranz, was }) {
  assert.ok(Math.abs(ist - soll) <= toleranz, `${was}: ${auf(ist, 3)}, erwartet ${soll} (± ${toleranz})`);
}

async function rechnung() {
  return {
    ziel: await ausKarte("bewegung", "ziel"),
    sprung: await ausKarte("bewegung", "sprung"),
    schritt: await ausKarte("bewegung", "schritt"),
    haltung: await ausKarte("bewegung", "haltung"),
    wortStoss: await ausKarte("bewegung", "wortStoss"),
  };
}

async function karteIn(stand, breite = REIHE_BREIT_PX) {
  const { ziel, sprung, schritt, haltung, wortStoss } = await rechnung();
  let zustand = sprung(ziel(stand, breite));
  return {
    zustand: () => zustand,
    haltung: () => haltung(zustand),
    wortGesagt(zeichen) {
      zustand = wortStoss(zustand, zeichen);
    },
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

for (const { fall, von, nach, s, soll } of [
  { fall: "Beim Ausholen zum Hinflug duckt sich der Flügel und dreht sich nach links", von: WARTET, nach: WAEHLT, s: 0.1, soll: { flap: -0.245, bend: 0.077, compression: 0, tipLag: 0, hoehePx: 2.3, drehungGrad: -6.1 } },
  { fall: "Beim Losfliegen schlägt der Flügel erst sanft", von: WARTET, nach: WAEHLT, s: 0.283, soll: { flap: 0.268, bend: 0.209, compression: 0.153, tipLag: 0.061, hoehePx: 0, drehungGrad: 0.5 } },
  { fall: "Am Anfang des Hinflugs neigt sich der Flügel in Flugrichtung", von: WARTET, nach: WAEHLT, s: 0.4, soll: { flap: -0.056, bend: 0.122, compression: 0.05, tipLag: -0.055, hoehePx: -0.84, drehungGrad: 2.3 } },
  { fall: "Mitten im Hinflug schlägt der Flügel", von: WARTET, nach: WAEHLT, s: 0.7, soll: { flap: 0.248, bend: 0.243, compression: 0.171, tipLag: 0.304, hoehePx: -0.5, drehungGrad: 4.2 } },
  { fall: "Beim Ausholen zum Rückflug duckt sich der Flügel und dreht sich nach rechts", von: SPRICHT, nach: BEENDET, s: 0.1, soll: { flap: -0.245, bend: 0.077, compression: 0, tipLag: 0, hoehePx: 2.3, drehungGrad: 6.1 } },
  { fall: "Gerade gelandet federt der Flügel kräftig nach", von: SPRICHT, nach: BEENDET, s: 1.3, soll: { flap: 0.735, bend: 0.401, compression: 0.225, tipLag: -0.088, hoehePx: -0.42, drehungGrad: 7.1 } },
  { fall: "Kurz nach der Landung wippt der Flügel zurück", von: SPRICHT, nach: BEENDET, s: 1.5, soll: { flap: 0.137, bend: 0.13, compression: 0.109, tipLag: 0.175, hoehePx: -0.64, drehungGrad: -2.6 } },
  { fall: "Nach dem Wippen atmet der Flügel ein", von: SPRICHT, nach: BEENDET, s: 1.8, soll: { flap: 0.064, bend: 0.058, compression: 0, tipLag: 0.003, hoehePx: 0, drehungGrad: -0.1 } },
  { fall: "In Ruhe atmet der Flügel wieder aus", von: SPRICHT, nach: BEENDET, s: 2.7, soll: { flap: 0.035, bend: 0.03, compression: 0, tipLag: 0, hoehePx: 0, drehungGrad: 0 } },
  { fall: "Nimmt niemand ab, hängt der Flügel schon im Rückflug", von: WAEHLT, nach: NICHT_ERREICHT, s: 0.9, soll: { flap: 0.193, bend: 0.132, compression: 0.085, tipLag: 0.085, hoehePx: 0.22, drehungGrad: -10.9 } },
  { fall: "Nimmt niemand ab, wippt der Flügel nach der Landung hängend nach", von: WAEHLT, nach: NICHT_ERREICHT, s: 1.9, soll: { flap: 0.053, bend: 0.118, compression: 0.075, tipLag: -0.102, hoehePx: -0.88, drehungGrad: -9.1 } },
  { fall: "Nimmt niemand ab, hängt der Flügel am Ende ruhig nach links", von: WAEHLT, nach: NICHT_ERREICHT, s: 3.5, soll: { flap: 0.001, bend: 0, compression: 0, tipLag: 0, hoehePx: 0, drehungGrad: -9 } },
]) {
  test(`Haltung des Flügels wie in der freigegebenen Vorlage: ${fall} (${s} s nach dem Wechsel)`, async () => {
    const karte = await karteIn(von);
    karte.nach(nach, s, BILDER_JE_SEKUNDE);
    const ist = karte.haltung();
    for (const [groesse, toleranz] of Object.entries(HALTUNG_GENAU)) nahe(ist[groesse], soll[groesse], { toleranz, was: groesse });
  });
}

for (const { fall, stand, s, streckung } of [
  { fall: "In der Warteschlange atmet die Büste ein", stand: WARTET, s: 0.35, streckung: 1.006 },
  { fall: "In der Warteschlange atmet die Büste wieder aus", stand: WARTET, s: 3.15, streckung: 0.988 },
  { fall: "Im Gespräch atmet die Büste nicht", stand: SPRICHT, s: 0.35, streckung: 1 },
]) {
  test(`${fall}: nach ${s} s ist sie auf das ${streckung}-Fache gestreckt`, async () => {
    const karte = await karteIn(stand);
    karte.nach(stand, s, BILDER_JE_SEKUNDE);
    nahe(karte.haltung().buesteStreckung, streckung, { toleranz: STRECKUNG_GENAU, was: "Streckung der Büste" });
  });
}

for (const { fall, von, mitten, umkehrNachS, dortPx, danach, fluegel, linie } of [
  { fall: "Endet der Anruf mitten im Hinflug, kehrt der Flügel von dort um, und die Linie ist am Ende voll", von: WARTET, mitten: WAEHLT, umkehrNachS: 0.73, dortPx: 130, danach: BEENDET, fluegel: 0, linie: 209 },
  { fall: "Scheitert der Anruf mitten im Hinflug, kehrt der Flügel von dort um, und die Linie ist am Ende eingezogen", von: WARTET, mitten: WAEHLT, umkehrNachS: 0.73, dortPx: 130, danach: NICHT_ERREICHT, fluegel: 0, linie: 104.9 },
  { fall: "Scheitert der Anruf kurz nach dem Losfliegen, kehrt der Flügel von dort um, und die Linie wächst bis zur eingezogenen Länge", von: WARTET, mitten: WAEHLT, umkehrNachS: 0.5, dortPx: 53, danach: NICHT_ERREICHT, fluegel: 0, linie: 104.9 },
  { fall: "Geht es mitten im Rückflug wieder ins Gespräch, kehrt der Flügel zur Büste um", von: SPRICHT, mitten: BEENDET, umkehrNachS: 0.73, dortPx: 130, danach: SPRICHT, fluegel: 260, linie: 209 },
  { fall: "Geht es mitten im Hinflug zurück in die Warteschlange, verschwindet die Linie", von: WARTET, mitten: WAEHLT, umkehrNachS: 0.73, dortPx: 130, danach: WARTET, fluegel: 0, linie: 0 },
]) {
  test(`Umkehren auf der Anrufkarte: ${fall}, ohne zu springen und ohne zu rucken`, async () => {
    const karte = await karteIn(von);
    karte.nach(mitten, umkehrNachS, BILDER_JE_SEKUNDE);
    const folge = karte.nach(danach, 4, BILDER_JE_SEKUNDE);
    const groessterSprung = (feld) => Math.max(...folge.slice(1).map((zustand, i) => Math.abs(zustand[feld] - folge[i][feld])));
    nahe(folge[0].fluegelPx, dortPx, { toleranz: 2 * WEITESTER_WEG_JE_BILD_PX, was: "Testaufbau: Flügel beim Umkehren in px" });
    for (const feld of ["fluegelPx", "liniePx"]) {
      assert.ok(groessterSprung(feld) <= WEITESTER_WEG_JE_BILD_PX, `${feld} springt um ${auf(groessterSprung(feld), 1)} px von einem Bild zum nächsten, erlaubt sind ${WEITESTER_WEG_JE_BILD_PX}`);
    }
    const { haltung } = await rechnung();
    const drehungen = folge.slice(0, BILDER_NACH_DEM_UMKEHREN + 1).map((zustand) => haltung(zustand).drehungGrad);
    const groessterRuck = Math.max(...drehungen.slice(1).map((grad, i) => Math.abs(grad - drehungen[i])));
    assert.ok(groessterRuck <= WEITESTE_DREHUNG_JE_BILD_GRAD, `Der Flügel dreht sich nach dem Umkehren um ${auf(groessterRuck, 1)}° von einem Bild zum nächsten, erlaubt sind ${WEITESTE_DREHUNG_JE_BILD_GRAD}°`);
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
    const { neigungGrad, deckkraft: gesehen } = karte.nach(nach, 2.5).at(-1);
    nahe(neigungGrad, neigung, { toleranz: GENAU_GRAD, was: "Neigung in Grad" });
    nahe(gesehen, deckkraft, { toleranz: GENAU_DECKKRAFT, was: "Deckkraft" });
  });
}

for (const { fall, von, nach, ruhe, hin, zurueck } of [
  { fall: "Nach dem Gespräch nickt die Büste zum Abschied kurz und steht danach wieder aufrecht", von: SPRICHT, nach: BEENDET, ruhe: 0, hin: 2.3, zurueck: -0.7 },
  { fall: "Hat nie jemand abgenommen, nickt die Büste nicht", von: WAEHLT, nach: NICHT_ERREICHT, ruhe: 7, hin: 7, zurueck: 7 },
]) {
  test(`Abschied auf der Anrufkarte: ${fall}`, async () => {
    const neigungen = (await karteIn(von)).nach(nach, 2.5).map(({ neigungGrad }) => neigungGrad);
    nahe(Math.max(...neigungen), hin, { toleranz: GENAU_GRAD, was: "Büste am weitesten nach rechts geneigt in Grad" });
    nahe(Math.min(...neigungen), zurueck, { toleranz: GENAU_GRAD, was: "Büste am weitesten nach links geneigt in Grad" });
    nahe(neigungen.at(-1), ruhe, { toleranz: GENAU_GRAD, was: "Büste 2,5 s nach dem Ende in Grad" });
  });
}

const HERMES_SPRICHT = { ...SPRICHT, spricht: "agent" };
const GEGENSTELLE_SPRICHT = { ...SPRICHT, spricht: "counterparty" };
const groesster = (werte) => Math.max(...werte);
const kleinster = (werte) => Math.min(...werte);

async function verlaufVon(karte, stand, sekunden) {
  const { haltung } = await rechnung();
  return karte.nach(stand, sekunden, BILDER_JE_SEKUNDE).slice(1).map((zustand, i) => ({ s: (i + 1) / BILDER_JE_SEKUNDE, ...haltung(zustand), ...zustand }));
}

for (const { fall, von, fluegelNachS, buesteNachS } of [
  { fall: "Nach dem Hinflug klopft der Flügel an und danach alle 1,7 s wieder", von: WARTET, fluegelNachS: [2.24, 3.94, 5.64], buesteNachS: [2.27, 3.97, 5.67] },
  { fall: "Steht der Flügel beim Wählen schon bei der Büste, klopft er nach 0,7 s an und danach alle 1,7 s wieder", von: WAEHLT, fluegelNachS: [0.96, 2.66, 4.36], buesteNachS: [0.99, 2.69, 4.39] },
]) {
  test(`Anklopfen auf der Anrufkarte: ${fall}, jedes Mal wackelt die Büste vom Stoß`, async () => {
    const verlauf = await verlaufVon(await karteIn(von), WAEHLT, fluegelNachS.at(-1) + 0.85);
    for (const [i, mitteS] of fluegelNachS.entries()) {
      const dabei = verlauf.filter(({ s }) => Math.abs(s - mitteS) <= 0.8);
      const vorn = dabei.reduce((bisher, bild) => (bild.fluegelPx > bisher.fluegelPx ? bild : bisher));
      const gekippt = dabei.reduce((bisher, bild) => (bild.neigungGrad < bisher.neigungGrad ? bild : bisher));
      const was = `Klopfen ${i + 1}`;
      nahe(vorn.fluegelPx, 267, { toleranz: 0.3, was: `${was}: Flügel am weitesten vorn in px` });
      nahe(vorn.hoehePx, -3.65, { toleranz: 0.3, was: `${was}: Höhe des Flügels am weitesten vorn in px, negativ ist höher als in Ruhe` });
      nahe(vorn.s, mitteS, { toleranz: 0.06, was: `${was}: Flügel am weitesten vorn nach s` });
      nahe(gekippt.neigungGrad, 1.9, { toleranz: 0.2, was: `${was}: Büste am weitesten gekippt in Grad` });
      nahe(gekippt.s, buesteNachS[i], { toleranz: 0.06, was: `${was}: Büste am weitesten gekippt nach s` });
      nahe(groesster(dabei.map(({ flap }) => flap)), 0.78, { toleranz: 0.05, was: `${was}: Flügelschlag` });
    }
  });
}

test("Nach dem Anklopfen wippt der Flügel nach: erst dreht er sich nach links, dann nach rechts", async () => {
  const drehungen = (await verlaufVon(await karteIn(WAEHLT), WAEHLT, 2.3)).filter(({ s }) => s >= 1.2).map(({ drehungGrad }) => drehungGrad);
  const links = kleinster(drehungen);
  const danach = drehungen.slice(drehungen.indexOf(links));
  nahe(links, -1.65, { toleranz: 0.3, was: "Drehung nach links in Grad" });
  nahe(groesster(danach), 1.13, { toleranz: 0.3, was: "Drehung danach nach rechts in Grad" });
});

for (const { fall, danach, fluegel } of [
  { fall: "Hebt jemand mitten im Klopfen ab, kommt der Flügel ohne zu springen zur Ruhe und klopft nicht weiter", danach: SPRICHT, fluegel: 260 },
  { fall: "Endet das Wählen mitten im Klopfen, fliegt der Flügel ohne zu springen zurück", danach: NICHT_ERREICHT, fluegel: 0 },
]) {
  test(`Anklopfen auf der Anrufkarte: ${fall}`, async () => {
    const karte = await karteIn(WARTET);
    karte.nach(WAEHLT, 2.24, BILDER_JE_SEKUNDE);
    nahe(karte.zustand().fluegelPx, 267, { toleranz: 0.5, was: "Testaufbau: Flügel mitten im Klopfen in px" });
    const orte = karte.nach(danach, 5, BILDER_JE_SEKUNDE).map(({ fluegelPx }) => fluegelPx);
    const sprung = groesster(orte.slice(1).map((px, i) => Math.abs(px - orte[i])));
    assert.ok(sprung <= WEITESTER_WEG_JE_BILD_PX, `Der Flügel springt um ${auf(sprung, 1)} px von einem Bild zum nächsten, erlaubt sind ${WEITESTER_WEG_JE_BILD_PX}`);
    const spaeter = orte.slice(2.5 * BILDER_JE_SEKUNDE);
    nahe(groesster(spaeter), fluegel, { toleranz: 0.1, was: "Flügel ab 2,5 s danach höchstens in px" });
    nahe(kleinster(spaeter), fluegel, { toleranz: 0.1, was: "Flügel ab 2,5 s danach mindestens in px" });
  });
}

test("Spricht Hermes, schlägt der Flügel leicht wie in der freigegebenen Vorlage, und die Büste steht still", async () => {
  const verlauf = (await verlaufVon(await karteIn(SPRICHT), HERMES_SPRICHT, 4)).filter(({ s }) => s > 1);
  nahe(groesster(verlauf.map(({ flap }) => flap)), 0.34, { toleranz: 0.03, was: "Flügelschlag nach oben" });
  nahe(kleinster(verlauf.map(({ flap }) => flap)), -0.115, { toleranz: 0.03, was: "Flügelschlag nach unten" });
  nahe(kleinster(verlauf.map(({ hoehePx }) => hoehePx)), -0.76, { toleranz: 0.1, was: "Flügel hebt sich in px" });
  nahe(groesster(verlauf.map(({ neigungGrad }) => Math.abs(neigungGrad))), 0, { toleranz: GENAU_GRAD, was: "Neigung der Büste in Grad" });
});

test("Spricht Hermes, schlägt der Flügel in 10 s 23-mal", async () => {
  const schlaege = (await verlaufVon(await karteIn(SPRICHT), HERMES_SPRICHT, 11)).filter(({ s }) => s > 1).map(({ flap }) => flap);
  const anstiege = schlaege.slice(1).filter((flap, i) => schlaege[i] <= 0.2 && flap > 0.2);
  nahe(anstiege.length, 23, { toleranz: 1, was: "Flügelschläge in 10 s" });
});

for (const { zeichen, neigung } of [
  { zeichen: 2, neigung: 1.31 },
  { zeichen: 8, neigung: 2.83 },
  { zeichen: 24, neigung: 2.83 },
]) {
  test(`Sagt die Gegenstelle ein Wort mit ${zeichen} Zeichen, kippt die Büste bis ${neigung}°; ab 8 Zeichen kippt sie nicht weiter`, async () => {
    const karte = await karteIn(SPRICHT);
    karte.wortGesagt(zeichen);
    nahe(groesster(karte.nach(SPRICHT, 1).map(({ neigungGrad }) => neigungGrad)), neigung, { toleranz: GENAU_GRAD, was: "Größte Neigung der Büste in Grad" });
  });
}

test("Spricht die Gegenstelle, neigt sich die Büste um 2,5°, und der Flügel schlägt nicht; danach richtet sie sich wieder auf", async () => {
  const karte = await karteIn(SPRICHT);
  const verlauf = await verlaufVon(karte, GEGENSTELLE_SPRICHT, 3);
  nahe(verlauf.at(-1).neigungGrad, 2.5, { toleranz: GENAU_GRAD, was: "Neigung der Büste in Grad" });
  assert.ok(groesster(verlauf.map(({ flap }) => Math.abs(flap))) <= 0.071, "Der Flügel atmet nur, er schlägt nicht");
  nahe(karte.nach(SPRICHT, 3).at(-1).neigungGrad, 0, { toleranz: GENAU_GRAD, was: "Neigung der Büste danach in Grad" });
});
