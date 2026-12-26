import assert from "node:assert/strict";
import { HTTP, PAID_INVOICES, PLAN_PRICES, json, runningSubscription, shownManagement, shownOrder, upgradePreview } from "./bezahlseite.js";
import { account } from "./neuer-kundenbereich-im-browser.js";
import { isShown, shownText } from "./neue-seite-im-browser.js";
import { HALF, inPage, isCovered, isInWindow } from "./startseite-im-browser.js";

export const SMALL_DESKTOP = Object.freeze({ width: 1001, height: 640 });
export const WIDEST_STACKED = Object.freeze({ width: 1000, height: 800 });

export const LONGER_THAN_THE_WAY_BACK_MS = 2600;

const PRO_TODAY_CENTS = 520;
const PRORATION_DATE = 1_790_000_000;

export const CHANGE = /^(?:Ändern|Change)$/i;
export const ANY_PDF = /^PDF$/;

export const PAYMENT_FRAME = `document.querySelector("main iframe")`;
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const managed = (subscription) => ({
  subscription: runningSubscription({ invoices: PAID_INVOICES, ...subscription }),
  state: (language) => json(HTTP.ok, JSON.parse(account({ language }).body)),
  setup: json(HTTP.ok, { clientSecret: "seti_attrappe_secret_attrappe" }),
  plans: PLAN_PRICES,
  preview: upgradePreview(PRO_TODAY_CENTS, PRORATION_DATE),
});

function wings() {
  return [...document.querySelectorAll("img")].filter((image) => /fluegel|wing/i.test(image.currentSrc) && !image.closest("footer") && isShown(image));
}

function logo() {
  return [...document.querySelectorAll("main a")].find((link) => /^Hermes/.test(shownText(link)) && new URL(link.href).pathname === "/");
}

function middleOf({ left, top, width, height }) {
  return { left: left + width / HALF, top: top + height / HALF };
}

function isInLogo(wing) {
  const { left, top } = middleOf(wing.getBoundingClientRect());
  const home = logo().getBoundingClientRect();
  const PLAY_PX = 10;
  return left > home.left - PLAY_PX && left < home.right && top > home.top - PLAY_PX && top < home.bottom + PLAY_PX;
}

function onlyWingInLogo() {
  return wings().length === 1 && isInLogo(wings()[0]);
}

function gapBetween(one, other) {
  const across = Math.max(one.left - other.right, other.left - one.right, 0);
  const down = Math.max(one.top - other.bottom, other.top - one.bottom, 0);
  return Math.hypot(across, down);
}

function isAt(target) {
  const TOUCHING_PX = 12;
  if (wings().length !== 1 || !isShown(target)) return false;
  const wing = wings()[0].getBoundingClientRect();
  const gapTo = (element) => gapBetween(wing, element.getBoundingClientRect());
  const others = [...document.querySelectorAll("main :is(input, button, iframe)")].filter(isShown);
  return gapTo(target) <= TOUCHING_PX && others.every((other) => gapTo(target) <= gapTo(other));
}

function innerPlace(input) {
  const { left, top, right, bottom } = input.getBoundingClientRect();
  if (input.type === "checkbox") return { left, top, right, bottom };
  const FRAME_EDGE_PX = 8;
  const style = getComputedStyle(input);
  const [across, down] = input.localName === "iframe" ? [FRAME_EDGE_PX, FRAME_EDGE_PX] : [parseFloat(style.paddingLeft), FRAME_EDGE_PX];
  return { left: left + across, top: top + down, right: right - across, bottom: bottom - down };
}

function hiddenByWing() {
  const TOLERANCE_PX = 2;
  const wing = wings()[0].getBoundingClientRect();
  const isUnderWing = (box) =>
    Math.min(box.right, wing.right) - Math.max(box.left, wing.left) > TOLERANCE_PX && Math.min(box.bottom, wing.bottom) - Math.max(box.top, wing.top) > TOLERANCE_PX;
  const inputs = [...document.querySelectorAll("main :is(input, iframe)")].filter(isShown).filter((input) => isUnderWing(innerPlace(input)));
  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const { parentElement: parent, data } = walker.currentNode;
    if (!data.trim() || !isShown(parent)) continue;
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    if ([...range.getClientRects()].some(isUnderWing)) texts.push(data.trim());
  }
  return [...inputs.map((input) => `Eingabe ${input.id || input.title}`), ...texts];
}

function landing() {
  const [wing] = wings();
  const { left, top } = middleOf(wing.getBoundingClientRect());
  return {
    hides: hiddenByWing(),
    isSeen: isInWindow(wing) && !isCovered(wing, wing.getBoundingClientRect()),
    catchesClicks: wing.contains(document.elementFromPoint(left, top)) || document.elementFromPoint(left, top)?.contains(wing) === true,
  };
}

function offsetFrom(target) {
  const wing = middleOf(wings()[0].getBoundingClientRect());
  const place = target.getBoundingClientRect();
  return { left: wing.left - place.left, top: wing.top - place.top };
}

function record() {
  window.wingSoFar = [];
  const look = (now) => {
    const shown = wings();
    const { left, top } = shown.length > 0 ? middleOf(shown[0].getBoundingClientRect()) : { left: null, top: null };
    const last = window.wingSoFar.at(-1);
    if (last?.left !== left || last?.top !== top || last?.count !== shown.length) {
      window.wingSoFar.push({ count: shown.length, left, top, inLogo: shown.length === 1 && isInLogo(shown[0]), since: now });
    }
    requestAnimationFrame(look);
  };
  look(performance.now());
}

const FUNCTIONS = [wings, logo, middleOf, isInLogo, onlyWingInLogo, gapBetween, isAt, innerPlace, hiddenByWing, landing, offsetFrom, record, isInWindow];
export const ofWing = (call) => inPage(call, { scope: "main", functions: FUNCTIONS });

export async function untilWing(tab, where, condition) {
  await tab.until(`Der Flügel ist ${where}`, ofWing(condition)).catch(async (error) => {
    const seen = await tab.evaluate(ofWing(`wings().map((wing) => ({ inLogo: isInLogo(wing), box: wing.getBoundingClientRect().toJSON() }))`));
    throw new Error(`${error.message}. Zu sehen sind ${seen.length} Flügel: ${JSON.stringify(seen)}`);
  });
  await tab.settle();
  assert.equal(await tab.evaluate(ofWing(condition)), true, `Der Flügel bleibt nicht ${where}`);
}
export const untilInLogo = (tab) => untilWing(tab, "im Logo", "onlyWingInLogo()");
export const untilAt = (tab, what, target) => untilWing(tab, `an: ${what}`, `isAt(${target})`);

export async function assertHidesNothing(tab, where) {
  const { hides, isSeen, catchesClicks } = await tab.evaluate(ofWing("landing()"));
  assert.deepEqual(hides, [], `${where}: Der Flügel liegt darauf`);
  assert.equal(isSeen, true, `${where}: Der Flügel ist verdeckt oder ragt aus dem Fenster`);
  assert.equal(catchesClicks, false, `${where}: Der Flügel fängt Klicks ab`);
}

async function startRecording(tab) {
  await untilInLogo(tab);
  await tab.evaluate(ofWing("record()"));
}

export async function flightSoFar(tab) {
  await tab.settle();
  const places = await tab.evaluate("window.wingSoFar");
  assert.deepEqual(places.filter(({ count }) => count !== 1), [], "Zeitweise ist kein Flügel oder mehr als einer zu sehen");
  return places;
}

export async function assertNeverLeftLogo(tab) {
  await wait(LONGER_THAN_THE_WAY_BACK_MS);
  const places = await flightSoFar(tab);
  assert.deepEqual(places.filter(({ inLogo }) => !inLogo), [], "Der Flügel hat das Logo verlassen");
}

export const orderingWithWing = (visit) => (given, check) =>
  visit(given, async (page) => {
    await shownOrder(page.tab);
    await startRecording(page.tab);
    await check(page);
  });

export const managingWithWing = (visit) => (given, check) =>
  visit({ ...managed(), ...given }, async (page) => {
    await shownManagement(page.tab);
    await startRecording(page.tab);
    await check(page);
  });
