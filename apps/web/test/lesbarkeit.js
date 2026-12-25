import assert from "node:assert/strict";
import { AA_NORMAL_TEXT, RATIO_DECIMALS, contrastOf } from "./kontrast.js";
import { shownText } from "./neue-seite-im-browser.js";
import { focusLook, inPage, inScope } from "./startseite-im-browser.js";

const MOST_TAB_STOPS = 40;

function colorBytes(color) {
  const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d");
  if (!CSS.supports("color", color) || color.includes("var(")) return null;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const { data } = context.getImageData(0, 0, 1, 1);
  return [...data];
}

function textLooks() {
  const withText = inScope("*").filter((element) => [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim()));
  return withText.map((element) => {
    const grounds = [];
    for (let box = element; box; box = box.parentElement) grounds.unshift(colorBytes(getComputedStyle(box).backgroundColor));
    return { text: shownText(element), look: { color: colorBytes(getComputedStyle(element).color), background: grounds.pop(), backdrop: grounds } };
  });
}

function focusedControl() {
  const element = document.activeElement;
  return { index: inScope("a[href], button, input, summary, [tabindex='0']").indexOf(element), look: focusLook(element) };
}

export const LOOK_FUNCTIONS = [colorBytes, textLooks, focusedControl];
const inMain = (call) => inPage(call, { scope: "main", functions: LOOK_FUNCTIONS });

export const hexOf = (bytes) => `#${Buffer.from(bytes).toString("hex")}`;

function ratioOf({ color, background, backdrop }) {
  return contrastOf({ color: hexOf(color), background: hexOf(background), backdrop: backdrop.map(hexOf) });
}

export function assertContrast(looks, where) {
  assert.ok(looks.length > 0, `${where}: kein sichtbarer Text`);
  const ratios = looks.map(({ text, look }) => ({ text, ratio: ratioOf(look) }));
  const faint = ratios.filter(({ ratio }) => ratio < AA_NORMAL_TEXT).map(({ text, ratio }) => `„${text}“ ${ratio.toFixed(RATIO_DECIMALS)}:1`);
  assert.deepEqual(faint, [], `${where}: Text mit zu wenig Kontrast, nötig ${AA_NORMAL_TEXT}:1`);
}

export async function assertEveryControlShowsFocus(tab) {
  const controls = await tab.evaluate(inMain("controls()"));
  const focused = new Map();
  for (let stop = 0; stop < MOST_TAB_STOPS && focused.size < controls.length; stop += 1) {
    await tab.press("Tab");
    const { index, look } = await tab.evaluate(inMain("focusedControl()"));
    if (index >= 0) focused.set(index, look);
  }
  assert.equal(focused.size, controls.length, `Mit Tab sind nur ${focused.size} von ${controls.length} Bedienelementen erreichbar`);
  const unmarked = controls.map((control, index) => ({ ...control, index })).filter(({ look, index }) => look === focused.get(index));
  assert.deepEqual(unmarked, [], "Diese Bedienelemente zeigen den Fokus nicht");
}
