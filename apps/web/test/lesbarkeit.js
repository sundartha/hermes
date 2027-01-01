import assert from "node:assert/strict";
import { AA_NORMAL_TEXT, RATIO_DECIMALS, contrastOf } from "./kontrast.js";
import { shownText } from "./neue-seite-im-browser.js";
import { NAME_ON_BUST, focusLook, inPage, inScope } from "./startseite-im-browser.js";

const MOST_TAB_STOPS = 40;
const HALF = 2;
const EDGE_PX = 10;
export const OUTSIDE_PX = 4;
export const MIN_SHAPE_CONTRAST = 3;
const VISIBLE_CHANGE = 1.5;
export const MIN_LOCKED_SHARE = 0.1;
export const MAX_NOISE_SHARE = 0.02;
export const MIN_TEXT_PX = 12;
export const MIN_BADGE_PX = 11;
const MIN_ORNAMENT_PX = 9;
export const LOGO_SUFFIX = /^(?:von|by) Sundartha$/;
export const BADGE = /^(?:Aktiv|Active|Gekündigt|Cancell?ed|Zahlung offen|Payment (?:open|due|pending))$/i;

const SIGN_AT_COLUMN = /, (?:vergoldet|gilded)$|^(?:Leihgabe von König|On loan from King) Midas\.$|^(?:Er wollte nur kurz|He just wanted to) /i;

function smallestAllowed(text) {
  if (text === NAME_ON_BUST || LOGO_SUFFIX.test(text) || SIGN_AT_COLUMN.test(text)) return MIN_ORNAMENT_PX;
  return BADGE.test(text) ? MIN_BADGE_PX : MIN_TEXT_PX;
}
export const tooSmall = (texts) => texts.filter(({ text, fontPx }) => fontPx < smallestAllowed(text)).map(({ text, fontPx }) => `„${text}“ ${fontPx} px`);

export function colorBytes(color) {
  const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d");
  if (!CSS.supports("color", color) || color.includes("var(")) return null;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const { data } = context.getImageData(0, 0, 1, 1);
  return [...data];
}

function textLooks() {
  const withText = inScope("*").filter((element) => element instanceof HTMLElement && [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim()));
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

async function decodePixels({ png, left, top, width, height }) {
  const CHANNELS = 4;
  const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
  const picture = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const context = Object.assign(document.createElement("canvas"), { width: picture.width, height: picture.height }).getContext("2d");
  context.drawImage(picture, 0, 0);
  const { data } = context.getImageData(left, top, width, height);
  return Array.from({ length: width * height }, (none, index) => [...data.slice(index * CHANNELS, (index + 1) * CHANNELS)]);
}

export async function pictureOfArea(tab, area) {
  await tab.settle();
  const { data: png } = await tab.cdp("Page.captureScreenshot", { format: "png" });
  return { ...area, pixels: await tab.evaluate(`(${decodePixels})(${JSON.stringify({ png, ...area })})`) };
}

export async function pictureOf(tab, element) {
  const area = await tab.evaluate(`((element) => {
    Object.assign(element.style, { position: "relative", top: "0px" });
    element.scrollIntoView({ block: "center", behavior: "instant" });
    const { top: unaligned } = element.getBoundingClientRect();
    element.style.top = Math.round(unaligned) - unaligned + "px";
    const box = element.getBoundingClientRect();
    const [left, top] = [Math.round(box.left) - ${OUTSIDE_PX}, Math.round(box.top) - ${OUTSIDE_PX}];
    return { left, top, width: Math.round(box.width) + 2 * ${OUTSIDE_PX}, height: Math.round(box.height) + 2 * ${OUTSIDE_PX} };
  })(${element})`);
  return pictureOfArea(tab, area);
}

export const contrastBetween = (one, other) => contrastOf({ color: hexOf(one), background: hexOf(other), backdrop: [] });

export function changedShare(one, other) {
  if (one.width !== other.width || one.height !== other.height) return 1;
  return one.pixels.filter((pixel, index) => contrastBetween(pixel, other.pixels[index]) >= VISIBLE_CHANGE).length / one.pixels.length;
}

function edgeContrast({ pixels, width, height }) {
  const middle = Math.floor(height / HALF) * width;
  const [ground, ...towardsInside] = pixels.slice(middle, middle + EDGE_PX);
  return Math.max(...towardsInside.map((pixel) => contrastBetween(pixel, ground)));
}

export async function faintEdges(tab, controls) {
  assert.equal(await tab.evaluate(`matchMedia("(forced-colors: active)").matches`), true, "Das Kontrastdesign ist nicht an, der Test misst nichts");
  const faint = [];
  for (const [name, element] of Object.entries(controls)) {
    const ratio = edgeContrast(await pictureOf(tab, element));
    if (ratio < MIN_SHAPE_CONTRAST) faint.push(`${name} ${ratio.toFixed(RATIO_DECIMALS)}:1`);
  }
  return faint;
}
