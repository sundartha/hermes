import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import { describeHome, partAt } from "./halte-im-browser.js";
import { whenScrollingRests } from "./neue-seite-im-browser.js";
import { inPage, sceneStops } from "./startseite-im-browser.js";

export const PHONE = Object.freeze({ width: 390, height: 664 });
export const PHONE_VERSION = '[data-fassung="desktop"]';
export const SHORT_SWIPE_PX = 150;
export const LONG_SWIPE_PX = 500;
export const ROUNDING_PX = 1;
const FLICK_STEPS = 8;
const FLICK_STEP_MS = 16;
const FLICK_FROM_EDGE = 0.25;
const MIDDLE = 0.5;

function partsAtEdges() {
  return { upper: partAt(0), lower: partAt(innerHeight - 1) };
}

function storyRange() {
  const { top, bottom } = document.querySelector('[data-geschichte="desktop"]').getBoundingClientRect();
  return { first: scrollY + top, last: scrollY + bottom - innerHeight };
}

const FUNCTIONS = [partAt, partsAtEdges, whenScrollingRests, sceneStops, storyRange];

export function ask(tab, call, functions = []) {
  return tab.evaluate(inPage(call, { scope: PHONE_VERSION, functions: [...FUNCTIONS, ...functions] }));
}

export async function swipeAndLetGo(tab, distanceDown) {
  await tab.swipe(-distanceDown);
  return ask(tab, "whenScrollingRests()");
}

export async function flick(tab, distanceDown) {
  const { width, height } = await tab.evaluate("({ width: innerWidth, height: innerHeight })");
  const start = { "x": width * MIDDLE, "y": height * (distanceDown > 0 ? 1 - FLICK_FROM_EDGE : FLICK_FROM_EDGE) };
  const touch = (type, touchPoints) => tab.cdp("Input.dispatchTouchEvent", { type, touchPoints });
  const sent = [touch("touchStart", [start])];
  for (let step = 1; step <= FLICK_STEPS; step += 1) {
    await pause(FLICK_STEP_MS);
    sent.push(touch("touchMove", [{ ...start, "y": start.y - (distanceDown * step) / FLICK_STEPS }]));
  }
  sent.push(touch("touchEnd", []));
  await Promise.all(sent);
  return ask(tab, "whenScrollingRests()");
}

export async function goTo(tab, place) {
  await tab.evaluate(`scrollTo({ top: ${place}, behavior: "instant" })`);
  return ask(tab, "whenScrollingRests()");
}

export async function assertOnePartFillsWindow(tab, when) {
  const { upper, lower } = await ask(tab, "partsAtEdges()");
  assert.equal(lower, upper, `${when}: Die Seite bleibt zwischen zwei Abschnitten stehen, oben ist „${upper}“ und unten „${lower}“ zu sehen`);
  assert.doesNotMatch(upper, /^dazwischen/, `${when}: Am Fensterrand ist kein Abschnitt zu sehen`);
  return upper;
}

export function describeOnPhone(title, groups) {
  describeHome(title, (inTab) => {
    const onPhone = (size, check) => inTab({ ...size, touch: true }, check);
    groups.forEach((tests) => tests(onPhone));
  });
}
