import assert from "node:assert/strict";
import { IN_PAGE, PHONE, SMALLEST_TOUCH_HEIGHT } from "./neuer-kundenbereich-im-browser.js";

const CLOSE = "Schließen";
const NEAR_TOP = 5;
const HANDLE_BELOW_EDGE = 16;
const FAR_PULL = 240;
const PULL_STEPS = 6;
const MOST_TAB_STOPS = 40;
const WHEEL_DOWN = 300;
const HALFWAY = 0.5;
export const ROUNDING = 1;

const inPage = (expression) => `(() => { ${IN_PAGE}; return ${expression}; })()`;
const pointAt = (left, top) => ({ "x": left, "y": top });

export const SHEET = inPage("openSheet()");
export const NO_SHEET = `!document.querySelector("dialog[open]")`;
export const CLOSE_BUTTON = inPage(`boxOf(shownButton(${JSON.stringify(CLOSE)}, { scope: document.querySelector("dialog[open]") }))`);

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

export async function assertPageScrolls(tab) {
  await tab.evaluate("scrollTo(0, 0)");
  await tab.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", ...pointAt(HALFWAY * PHONE.width, HALFWAY * PHONE.height), deltaX: 0, deltaY: WHEEL_DOWN });
  await tab.until("Die Seite lässt sich wieder scrollen", "scrollY > 0");
}

export async function assertAtBottom(tab, message) {
  const { bottom } = await tab.evaluate(SHEET);
  assert.ok(Math.abs(bottom - PHONE.height) <= ROUNDING, `${message} (Unterkante bei ${bottom} px)`);
}

export function assertTouchable(controls, size) {
  const tooSmall = controls.filter(({ height }) => Math.round(height) < SMALLEST_TOUCH_HEIGHT).map(({ text, height }) => `„${text}“ ${height} px`);
  assert.deepEqual(tooSmall, [], `${size.width} px: Das ist niedriger als ${SMALLEST_TOUCH_HEIGHT} px`);
}

export async function assertSheetUsable(tab, size) {
  const sheet = await tab.evaluate(SHEET);
  assertTouchable(sheet.buttons, size);
  assert.ok(sheet.top > 0 && sheet.bottom <= size.height + ROUNDING, `Das Blatt ragt aus dem Bildschirm (${sheet.top} bis ${sheet.bottom} px)`);
  const close = await tab.evaluate(CLOSE_BUTTON);
  assert.ok(close.top >= 0 && close.bottom <= size.height, "Das Kreuz zum Schließen ist bei langem Inhalt nicht zu sehen");
}
