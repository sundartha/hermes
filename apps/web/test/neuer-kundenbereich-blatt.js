import assert from "node:assert/strict";
import { IN_PAGE, PHONE } from "./neuer-kundenbereich-im-browser.js";

const CLOSE = "Schließen";
const NEAR_TOP = 5;
const HANDLE_BELOW_EDGE = 16;
const FAR_PULL = 240;
const PULL_STEPS = 6;
const MOST_TAB_STOPS = 40;
const WHEEL_DOWN = 300;
const HALFWAY = 0.5;
const ROUNDING = 1;

export const inPage = (expression) => `(() => { ${IN_PAGE}; return ${expression}; })()`;
const pointAt = (left, top) => ({ "x": left, "y": top });

export const SHEET = inPage("openSheet()");
export const NO_SHEET = `!document.querySelector("dialog[open]")`;
export const WINDOW_OPEN = inPage("Boolean(openSheet())");
export const WINDOW_TEXTS = inPage("openSheet()?.texts ?? []");
export const windowSays = (text) => `${WINDOW_TEXTS}.join(" ").includes(${JSON.stringify(text)})`;
const CLOSE_BUTTON = inPage(`boxOf(shownButton(${JSON.stringify(CLOSE)}, { scope: document.querySelector("dialog[open]") }))`);

export async function tapInto(tab, { left, right, top, bottom }) {
  await tab.clickAt(HALFWAY * (left + right), HALFWAY * (top + bottom));
}

export async function tapClose(tab) {
  await tab.settle();
  await tapInto(tab, await tab.evaluate(CLOSE_BUTTON));
}

const touch = (tab, type, touchPoints) => tab.cdp("Input.dispatchTouchEvent", { type, touchPoints });

export async function takeHandle(tab) {
  const { top, left, right } = await tab.evaluate(SHEET);
  const middle = Math.round(HALFWAY * (left + right));
  const start = Math.round(top) + HANDLE_BELOW_EDGE;
  await touch(tab, "touchStart", [pointAt(middle, start)]);
  return {
    async pull(distance) {
      for (let step = 1; step <= PULL_STEPS; step += 1) await touch(tab, "touchMove", [pointAt(middle, start + (distance * step) / PULL_STEPS)]);
    },
    letGo: () => touch(tab, "touchEnd", []),
  };
}

export async function pullDown(tab, distance = FAR_PULL) {
  const finger = await takeHandle(tab);
  await finger.pull(distance);
  await finger.letGo();
}

export const WAYS_TO_CLOSE_WINDOW = [
  ["Escape", (tab) => tab.press("Escape")],
  ["das Kreuz", tapClose],
  ["einen Tipp daneben", (tab) => tab.clickAt(HALFWAY * PHONE.width, NEAR_TOP)],
];

export const WAYS_TO_CLOSE_SHEET = [
  ...WAYS_TO_CLOSE_WINDOW,
  ["Wegziehen nach unten", (tab) => pullDown(tab)],
];

export async function tabUntil(tab, name, hasFocus) {
  for (let stop = 0; stop < MOST_TAB_STOPS; stop += 1) {
    if (await tab.evaluate(hasFocus)) return;
    await tab.press("Tab");
  }
  assert.fail(`„${name}“ ist mit der Tabulatortaste nicht erreichbar`);
}

export async function wheelDownOver(tab, { left, right, top, bottom }) {
  await tab.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", ...pointAt(HALFWAY * (left + right), HALFWAY * (top + bottom)), deltaX: 0, deltaY: WHEEL_DOWN });
}

export async function assertPageScrolls(tab) {
  await tab.evaluate("scrollTo(0, 0)");
  await wheelDownOver(tab, { left: 0, right: PHONE.width, top: 0, bottom: PHONE.height });
  await tab.until("Die Seite lässt sich wieder scrollen", "scrollY > 0");
}

export async function assertCallListScrolls(tab, name) {
  const row = `callRow(${JSON.stringify(name)})`;
  const before = await tab.evaluate(inPage(`boxOf(${row})`));
  await wheelDownOver(tab, before);
  await tab.until("Die Liste der Anrufe lässt sich wieder scrollen", inPage(`${row}.getBoundingClientRect().top < ${before.top}`));
  assert.equal(await tab.evaluate("scrollY"), 0, "Statt der Liste der Anrufe hat sich die ganze Seite bewegt");
}

export async function assertAtBottom(tab, message) {
  const { bottom } = await tab.evaluate(SHEET);
  assert.ok(Math.abs(bottom - PHONE.height) <= ROUNDING, `${message} (Unterkante bei ${bottom} px)`);
}
