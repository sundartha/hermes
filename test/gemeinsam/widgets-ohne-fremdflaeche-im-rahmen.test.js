import { test } from "node:test";
import assert from "node:assert/strict";
import { ausgelieferteWidgets } from "./hilfe-7235-widgets.js";
import { befundeImRahmen, decodePng, findChrome, isHostGround, renderInFrame } from "./widget-im-rahmen.js";

const WIDGET_IDS = ["agent-status", "my-number", "calls", "call"];
const CHAT_FRAME = 735;
const HANDY_FRAME = 320;
const BREITER_FRAME = 1200;
const WIDE_FRAME = 900;
const NARROW_FRAME = 360;
const CORNER = 30;
const BAND = 6;
const SKIP = findChrome() ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const chrome = findChrome();
const OPTIONS = { skip: SKIP, timeout: 120000 };
const DUNKLER_CHAT_HELLES_GERAET = { colorScheme: "dark", theme: "dark", prefersColorScheme: "light" };

function hostGroundInBands(image) {
  const found = [];
  for (let y = CORNER; y < image.height - CORNER; y += 1) {
    for (let x = 0; x < BAND; x += 1) {
      if (isHostGround(image.at(x, y))) found.push(`links ${x},${y}`);
      if (isHostGround(image.at(image.width - 1 - x, y))) found.push(`rechts ${image.width - 1 - x},${y}`);
    }
  }
  for (let x = CORNER; x < image.width - CORNER; x += 1) {
    for (let y = 0; y < BAND; y += 1) {
      if (isHostGround(image.at(x, y))) found.push(`oben ${x},${y}`);
      if (isHostGround(image.at(x, image.height - 1 - y))) found.push(`unten ${x},${image.height - 1 - y}`);
    }
  }
  return found;
}

async function befundeJeWidget(frame, pruefe) {
  const widgets = await ausgelieferteWidgets();
  assert.deepEqual(Object.keys(widgets).sort(), [...WIDGET_IDS].sort());
  const befunde = [];
  for (const id of WIDGET_IDS) {
    const shot = await renderInFrame(chrome, widgets[id], frame);
    for (const befund of pruefe(shot)) befunde.push(`${id}: ${befund}`);
  }
  return befunde;
}

test("Karte füllt einen 320 px schmalen Rahmen im dunklen Chat auf hellem Gerät ohne fremde Fläche", OPTIONS, async () => {
  const befunde = await befundeJeWidget({ width: HANDY_FRAME, ...DUNKLER_CHAT_HELLES_GERAET }, (shot) => befundeImRahmen(shot, HANDY_FRAME));
  assert.deepEqual(befunde, [], "jedes Widget füllt den 320-px-Rahmen, die Ecken zeigen nur den Gastgrund");
});

test("Karte füllt einen 1200 px breiten Rahmen im dunklen Chat auf hellem Gerät ohne fremde Fläche", OPTIONS, async () => {
  const befunde = await befundeJeWidget({ width: BREITER_FRAME, ...DUNKLER_CHAT_HELLES_GERAET }, (shot) => befundeImRahmen(shot, BREITER_FRAME));
  assert.deepEqual(befunde, [], "jedes Widget füllt den 1200-px-Rahmen, die Ecken zeigen nur den Gastgrund");
});

test("Wechselt der Chat bei offener Karte von hell auf dunkel, bleibt der Rahmen durchsichtig", OPTIONS, async () => {
  const frame = { width: CHAT_FRAME, colorScheme: "light", theme: "light", switchTo: "dark", prefersColorScheme: "light" };
  const befunde = await befundeJeWidget(frame, (shot) => befundeImRahmen(shot, CHAT_FRAME));
  assert.deepEqual(befunde, [], "nach host-context-changed mit theme dark zeigen die Ecken weiter den Gastgrund");
});

test("Übernimmt der Host die gemeldete Breite, bleibt ein 900 px breiter Rahmen 900 px breit und die Karte füllt ihn", OPTIONS, async () => {
  const befunde = await befundeJeWidget({ width: WIDE_FRAME, honorWidth: true }, (shot) => befundeImRahmen(shot, WIDE_FRAME));
  assert.deepEqual(befunde, [], "die gemeldete Breite ist die Rahmenbreite, nicht eine feste Kartenbreite");
});

test("Karte füllt einen schmalen Rahmen vollständig", OPTIONS, async () => {
  const befunde = await befundeJeWidget({ width: NARROW_FRAME }, (shot) => [
    ...(shot.width === NARROW_FRAME ? [] : [`Rahmen ${shot.width} px statt ${NARROW_FRAME} px`]),
    ...hostGroundInBands(decodePng(shot.png)).slice(0, 3),
  ]);
  assert.deepEqual(befunde, []);
});
