import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { gewichtig, richtungDesFingers, stelleUnterDemFinger, zielImFreien, zielNachDemLoslassen } from "../src/scripts/startseite/finger.js";
import { neueGeste } from "../src/scripts/startseite/geste.js";
import { haltMitElement, naechsterHalt, rolleBis, zoneAus } from "../src/scripts/startseite/zonen.js";

const deltasFrom = (text) => text.split(" ").map(Number);

const FRAME_MS = 16;
const GLIDE_MS = 2400;
const TRACKPAD_NOTCH = 3;
const NOTCH_PX = 100;
const NOTCH_UNITS = 120;
const FAST_NOTCH_MS = 40;
const STEADY_NOTCH_MS = 100;
const PAUSE_MS = 400;
const FADED_AFTER = 30;
const MIDWAY = 20;
const FIVE_NOTCHES = 5;
const LONG_TURN_NOTCHES = 26;
const WINDOW_PX = 800;
const GENTLE_FLICK = deltasFrom("1 3 6 6 5 5 4 4 3 3 3 2 2 2 2 1 1 1 1 1 1 1 1");
const STRONG_FLICK = deltasFrom("14 36 158 175 155 136 120 104 100 89 78 69 61 54 48 42 37 33 29 25 23 19 17 15 13 12 10 9 8 7 6 6 4 4 3 2 2 1 1");
const UNEVEN_FLICK = deltasFrom("30 230 400 365 322 173 79 74 136 62 113 99 88 40 38 68 60 54 47 42 19 35 31 27 24 21 19 9 16 14 12 11 5 5 8 8 6 6 5 4 2 2 1");

const trackpad = (deltas) => deltas.map((delta) => ({ delta, raste: -TRACKPAD_NOTCH * delta, afterMs: FRAME_MS }));
const upwards = (deltas) => deltas.map((delta) => -delta);
const wheelNotch = (afterMs) => ({ delta: NOTCH_PX, raste: -NOTCH_UNITS, afterMs });
const wheelTurn = (length, afterMs) => Array.from({ length }, () => wheelNotch(afterMs));
const later = (afterMs, [first, ...rest]) => [{ ...first, afterMs }, ...rest];

function stepsTaken(events) {
  const gesture = neueGeste();
  const steps = [];
  let now = 0;
  let glidesUntil = 0;
  for (const { delta, raste, afterMs } of events) {
    now += afterMs;
    gesture.lies({ delta, raste, zeit: now, faehrt: now < glidesUntil });
    if (gesture.verbraucht() || !gesture.reicht()) continue;
    gesture.verbrauche();
    glidesUntil = now + GLIDE_MS;
    steps.push(gesture.richtung());
  }
  return steps;
}

describe("Startseite: Wie weit ein Wisch oder ein Raddreh führt", () => {
  const GESTURES = {
    "Ein sanfter Wisch auf dem Trackpad führt einen Halt weiter": [trackpad(GENTLE_FLICK), [1]],
    "Ein kräftiger Wisch führt trotz seines Schwungs nur einen Halt weiter": [trackpad(STRONG_FLICK), [1]],
    "Auch wenn der Rechner stockt und der Schwung ungleich ankommt, bleibt es ein Halt": [trackpad(UNEVEN_FLICK), [1]],
    "Ein Wisch nach oben führt einen Halt zurück": [trackpad(upwards(STRONG_FLICK)), [-1]],
    "Ein zweiter Wisch nach einer Pause führt noch einen Halt weiter": [[...trackpad(STRONG_FLICK), ...later(PAUSE_MS, trackpad(STRONG_FLICK))], [1, 1]],
    "Ein zweiter Wisch in den ausklingenden Schwung hinein zählt auch": [[...trackpad(STRONG_FLICK.slice(0, FADED_AFTER)), ...trackpad(STRONG_FLICK)], [1, 1]],
    "Wer mitten im Schwung umkehrt, kommt zurück": [[...trackpad(STRONG_FLICK.slice(0, MIDWAY)), ...trackpad(upwards(STRONG_FLICK))], [1, -1]],
    "Ruhende Finger bewegen nichts": [trackpad(deltasFrom("1 1 2 1")), []],
    "Eine Raste am Mausrad führt einen Halt weiter": [[wheelNotch(0)], [1]],
    "Fünf schnelle Rasten sind ein Dreh und führen einen Halt weiter": [wheelTurn(FIVE_NOTCHES, FAST_NOTCH_MS), [1]],
    "Wer am Mausrad weiterdreht, kommt nach jeder Ankunft weiter": [wheelTurn(LONG_TURN_NOTCHES, STEADY_NOTCH_MS), [1, 1]],
  };
  for (const [name, [events, expected]] of Object.entries(GESTURES)) {
    test(name, () => assert.deepEqual(stepsTaken(events), expected));
  }

  const FINGERS = [
    ["Schnell nach oben gewischt: weiter", { weg: 60, tempo: 0.8 }, 1],
    ["Schnell nach unten gewischt: zurück", { weg: -60, tempo: -0.8 }, -1],
    ["Langsam und weit gezogen: weiter", { weg: 200, tempo: 0 }, 1],
    ["Nur ein wenig gezogen: bleibt am Halt", { weg: 20, tempo: 0.05 }, 0],
    ["Weit gezogen, dann schnell zurück: bleibt am Halt", { weg: 200, tempo: -0.8 }, 0],
  ];
  for (const [name, finger, expected] of FINGERS) {
    test(`Finger, ${name}`, () => assert.equal(zielNachDemLoslassen({ ...finger, hoehe: WINDOW_PX }), expected));
  }

  const TALL_SECTION = { zurueck: 1000, vor: 1400 };
  const FINGERS_INSIDE = [
    { name: "langsam losgelassen: bleibt dort stehen", finger: { stelle: 1150, tempo: 0.05 }, stop: 1150 },
    { name: "schnell nach oben gewischt: bis zum unteren Rand", finger: { stelle: 1150, tempo: 0.8 }, stop: 1400 },
    { name: "schnell nach unten gewischt: bis zum oberen Rand", finger: { stelle: 1150, tempo: -0.8 }, stop: 1000 },
    { name: "noch vor dem Abschnitt losgelassen: an seinen Anfang", finger: { stelle: 900, tempo: 0 }, stop: 1000 },
  ];
  for (const { name, finger, stop } of FINGERS_INSIDE) {
    test(`Finger in einem Abschnitt, der höher als das Fenster ist, ${name}`, () => assert.equal(zielImFreien(TALL_SECTION, finger), stop));
  }

  const PULLS = [
    { name: "Vom Halt aus folgt die Seite dem Finger", limits: { ab: 800, zurueck: 0, vor: 1600 }, pulled: 30, place: 830 },
    { name: "Mitten in der Fahrt aufgesetzt, geht es genau dort weiter, wo die Seite gerade ist", limits: { ab: 250, zurueck: 0, vor: 1600 }, pulled: 30, place: 280 },
    { name: "Weiter als bis zum nächsten Halt zieht der Finger nicht", limits: { ab: 1500, zurueck: 0, vor: 1600 }, pulled: 300, place: 1600 },
    { name: "Aufgesetzt, bevor die Fahrt im Abschnitt ist, springt die Seite nicht an seinen Anfang", limits: { ab: 700, zurueck: 1000, vor: 1400 }, pulled: 30, place: 730 },
  ];
  for (const { name, limits, pulled, place } of PULLS) {
    test(name, () => assert.equal(stelleUnterDemFinger(limits, pulled), place));
  }
});

describe("Startseite: Wann ein Finger die Seite weiterschiebt", () => {
  const DIRECTIONS = [
    { name: "Gerade nach oben gewischt: die Seite geht mit", moved: { quer: 0, hoch: 12 }, direction: "hoch" },
    { name: "Die ersten 3 px gehen zur Seite: noch offen, der nächste Schritt entscheidet", moved: { quer: 3, hoch: 0 }, direction: "offen" },
    { name: "Nach 3 px zur Seite geht es nach oben: die Seite geht mit", moved: { quer: 3, hoch: 20 }, direction: "hoch" },
    { name: "Schräg gewischt, etwas mehr zur Seite als nach oben: die Seite geht mit", moved: { quer: 30, hoch: 20 }, direction: "hoch" },
    { name: "Deutlich zur Seite gewischt: noch offen, die Seite bleibt liegen", moved: { quer: 30, hoch: 4 }, direction: "offen" },
    { name: "Erst deutlich zur Seite, dann nach oben gewischt: die Seite geht mit", moved: { quer: 30, hoch: 15 }, direction: "hoch" },
    { name: "Zur Seite gewischt in einer Reihe, die sich seitlich schieben lässt: sofort die Reihe, nicht die Seite", moved: { quer: 3, hoch: 0, rolltQuer: true }, direction: "quer" },
    { name: "Nach oben gewischt in einer Reihe, die sich seitlich schieben lässt: die Seite geht mit", moved: { quer: 2, hoch: 9, rolltQuer: true }, direction: "hoch" },
  ];
  for (const { name, moved, direction } of DIRECTIONS) {
    test(name, () => assert.equal(richtungDesFingers(moved), direction));
  }
});

describe("Startseite: Wie schwer die Szene unter dem Finger liegt", () => {
  const WEIGHTS = [
    { name: "Beim ersten Pixel folgt sie dem Finger genau", pulled: 1, moved: 1 },
    { name: "Nach einem Viertel des Fensters bleibt sie etwas zurück", pulled: 200, moved: 153 },
    { name: "Auch nach dem ganzen Fenster ist sie noch nicht halb weiter", pulled: 800, moved: 321 },
    { name: "Nach oben gezogen liegt sie genauso schwer", pulled: -200, moved: -153 },
    { name: "Ohne Zug bleibt sie liegen", pulled: 0, moved: 0 },
  ];
  for (const { name, pulled, moved } of WEIGHTS) {
    test(name, () => assert.equal(Math.round(gewichtig(pulled, WINDOW_PX)), moved));
  }
});

describe("Startseite: Wo die Seite hält", () => {
  const SECTIONS = [
    { name: "Ein Abschnitt, der kaum höher als das Fenster ist, hat einen Halt in seiner Mitte", section: { von: 1000, bis: 1040, letzter: false }, first: 1020, last: 1020 },
    { name: "Klappt am iPhone die Leiste ein und aus, hat ein Abschnitt trotzdem nur einen Halt", section: { von: 1000, bis: 1100, letzter: false, spiel: 100 }, first: 1050, last: 1050 },
    { name: "Am letzten Abschnitt hält die Seite an ihrem Ende", section: { von: 1000, bis: 1040, letzter: true }, first: 1040, last: 1040 },
    { name: "Ein deutlich höherer Abschnitt hält oben und unten", section: { von: 1000, bis: 1400, letzter: false }, first: 1000, last: 1400 },
  ];
  for (const { name, section, first, last } of SECTIONS) {
    test(name, () => assert.deepEqual(zoneAus({ ...section, hoehe: WINDOW_PX }), [first, last]));
  }

  const STOPS = [0, WINDOW_PX, WINDOW_PX + WINDOW_PX];
  const NEXT = [
    { name: "vom Halt aus nach unten", from: { stelle: 800, richtung: 1 }, stop: 1600 },
    { name: "vom Halt aus nach oben", from: { stelle: 800, richtung: -1 }, stop: 0 },
    { name: "knapp vor einem Halt nicht nur ein paar Pixel", from: { stelle: 780, richtung: 1 }, stop: 1600 },
    { name: "am Ende nirgendwohin", from: { stelle: 1600, richtung: 1 }, stop: 1600 },
  ];
  for (const { name, from, stop } of NEXT) {
    test(`Weiter geht es ${name}`, () => assert.equal(naechsterHalt(STOPS, { ...from, hoehe: WINDOW_PX }), stop));
  }

  const SECTION_START = 1000;
  const SECTION_END = 1600;
  const ROLLS = [
    { name: "mitten im Abschnitt geht es so weit wie gedreht", from: { stelle: 1000, delta: 120, rand: SECTION_END }, stop: 1120 },
    { name: "bliebe unten nur ein kleiner Rest, geht es gleich bis ans Ende", from: { stelle: 1475, delta: 120, rand: SECTION_END }, stop: 1600 },
    { name: "bliebe oben nur ein kleiner Rest, geht es gleich bis an den Anfang", from: { stelle: 1125, delta: -120, rand: SECTION_START }, stop: 1000 },
    { name: "über das Ende hinaus geht es nie", from: { stelle: 1500, delta: 400, rand: SECTION_END }, stop: 1600 },
  ];
  for (const { name, from, stop } of ROLLS) {
    test(`Im hohen Abschnitt: ${name}`, () => assert.equal(rolleBis({ ...from, hoehe: WINDOW_PX }), stop));
  }

  const FOCUS = [
    { name: "steht der Knopf schon im Bild, bewegt sich nichts", button: { von: 1100, oben: 1200, unten: 1240 }, stop: 1100 },
    { name: "liegt er unter dem Fenster, rückt er in die Mitte", button: { von: 1000, oben: 1900, unten: 1940 }, stop: 1520 },
    { name: "liegt er in einem anderen Abschnitt, hält die Seite an dessen Anfang", button: { von: 200, oben: 1100, unten: 1140 }, stop: 1000 },
  ];
  for (const { name, button, stop } of FOCUS) {
    test(`Mit Tab: ${name}`, () => assert.equal(haltMitElement([SECTION_START, SECTION_END], { ...button, hoehe: WINDOW_PX }), stop));
  }
});
