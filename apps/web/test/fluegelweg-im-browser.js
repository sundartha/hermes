import assert from "node:assert/strict";
import { flyingWing } from "./fluegel-im-browser.js";
import { isInSight, middleOf, WING_FUNCTIONS } from "./fluegelflug-im-browser.js";
import { isShown } from "./neue-seite-im-browser.js";
import { chooseLanguage, HALF, inPage, wingFloatsBesideHermes, wrongAboutWingInCorner } from "./startseite-im-browser.js";

const FLYING = "der fliegende";
const FIXED = "ein fester";

const SEATS = Object.freeze({
  loslegen: "im Ablauf oben rechts, am Handy über Hermes",
  schutz: "im Schutz oben rechts, am Handy neben Hermes",
  preise: "frei über der Karte Pro, am Handy auf ihr",
  fragen: "neben der Überschrift der Fragen",
  schluss: "groß im Schluss",
});
const WING_AT = Object.freeze({ loslegen: FIXED, schutz: FLYING, preise: FLYING, fragen: FLYING, schluss: FLYING });
const SECTIONS_WITH_FIXED_WING = ["loslegen", "schutz", "schluss"];

function sectionOf(stop) {
  const version = [...document.querySelectorAll("[data-fassung]")].find((element) => element.checkVisibility());
  return stop === "schluss" ? version.querySelector(":scope > :last-child") : version.querySelector(`[data-anker="${stop}"]`);
}

function isAtMiddleOfWindow(stop) {
  const { top, bottom } = sectionOf(stop).getBoundingClientRect();
  return top <= innerHeight / HALF && bottom >= innerHeight / HALF;
}

function sitsBesideHeadingOrHermes(stop) {
  const NARROWEST_WITH_ROOM_BESIDE_HEADING = { loslegen: 560, schutz: 700 };
  window.scopeUnderTest = `[data-fassung="desktop"] [data-anker="${stop}"]`;
  if (!isAtMiddleOfWindow(stop)) return false;
  return innerWidth < NARROWEST_WITH_ROOM_BESIDE_HEADING[stop] ? wingFloatsBesideHermes() : wrongAboutWingInCorner().length === 0;
}

function atProCard(wing) {
  const SHADOW_PER_WIDTH = 0.12;
  const [large, small] = [".tarif-pro", ".tk-pro"].map((card) => sectionOf("preise").querySelector(card));
  const { left, right, top, bottom } = (large.checkVisibility() ? large : small).getBoundingClientRect();
  const middle = middleOf(wing).left;
  const isAbove = wing.bottom + SHADOW_PER_WIDTH * wing.width < top && wing.bottom > top - wing.height / HALF;
  const isOnCard = wing.top > top && wing.bottom < bottom;
  return middle > left && middle < right && (large.checkVisibility() ? isAbove : isOnCard);
}

function besideQuestionsHeading(wing) {
  const text = document.createRange();
  text.selectNodeContents(sectionOf("fragen").querySelector("h2"));
  const lastWord = [...text.getClientRects()].at(-1);
  const { left, top } = middleOf(wing);
  return left > lastWord.right && wing.left < lastWord.right + lastWord.height && top > lastWord.top - lastWord.height / HALF && top < lastWord.bottom;
}

function largeInClosing(wing) {
  const LARGE = 1.5;
  const section = sectionOf("schluss").getBoundingClientRect();
  const heading = sectionOf("schluss").querySelector("h2");
  const isInside = wing.top > section.top && wing.bottom < section.bottom;
  return isInside && wing.height > LARGE * parseFloat(getComputedStyle(heading).fontSize);
}

function seatNameOf(wing) {
  if (!wing) return "kein Flügel zu sehen";
  const sits = {
    loslegen: () => sitsBesideHeadingOrHermes("loslegen"),
    schutz: () => sitsBesideHeadingOrHermes("schutz"),
    preise: () => atProCard(wing),
    fragen: () => besideQuestionsHeading(wing),
    schluss: () => largeInClosing(wing),
  };
  const seat = Object.keys(sits).find((stop) => sits[stop]());
  return SEATS[seat] ?? `an keinem Platz (${JSON.stringify(wing)})`;
}

function flyingWingInWindow() {
  return flyingWing({ inside: { left: 0, top: 0, right: innerWidth, bottom: innerHeight } });
}

function fixedWingsInSections() {
  return SECTIONS_WITH_FIXED_WING.flatMap((stop) => [...sectionOf(stop).querySelectorAll('img[src*="reel-fluegel"]')]).filter(isInSight);
}

function textsUnder(wing) {
  const lines = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const covered = [];
  while (lines.nextNode()) {
    const { currentNode: node } = lines;
    if (!node.data.trim() || !isShown(node.parentElement)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const touching = [...range.getClientRects()].filter((line) => line.left < wing.right && line.right > wing.left && line.top < wing.bottom && line.bottom > wing.top);
    if (touching.some((line) => flyingWing({ inside: line }))) covered.push(node.data.replace(/\s+/g, " ").trim());
  }
  return covered;
}

async function wingComesToRest() {
  const STILL_FRAMES = 30;
  const STILL_PX = 3;
  const GIVE_UP_MS = 10_000;
  const end = performance.now() + GIVE_UP_MS;
  let from = null;
  for (let still = 0; still < STILL_FRAMES && performance.now() < end; still += 1) {
    await new Promise((done) => requestAnimationFrame(done));
    const wing = flyingWingInWindow();
    const here = wing ? middleOf(wing) : { left: 0, top: 0 };
    if (from && Math.hypot(here.left - from.left, here.top - from.top) <= STILL_PX) continue;
    from = here;
    still = 0;
  }
}

function describeWing({ stop, seat, wings, covered = [] }) {
  return `#${stop}: ${[seat, ...wings, ...covered.map((text) => `verdeckt „${text}“`)].join(", ")}`;
}

async function wingAt(stop) {
  if (stop === "schluss") scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
  else sectionOf(stop).scrollIntoView({ block: "start", behavior: "instant" });
  await wingComesToRest();
  return wingsInWindow(stop);
}

function scrollToFixedWing(stop) {
  const wing = [...sectionOf(stop).querySelectorAll('img[src*="reel-fluegel"]')].find(isShown);
  (wing ?? sectionOf(stop)).scrollIntoView({ block: "center", behavior: "instant" });
}

function wingsInWindow(stop) {
  const flying = flyingWingInWindow();
  const fixed = fixedWingsInSections();
  const wings = [...(flying ? [FLYING] : []), ...fixed.map(() => FIXED)];
  const covered = flying ? textsUnder(flying) : [];
  return describeWing({ stop, seat: seatNameOf(flying ?? fixed[0]?.getBoundingClientRect()), wings, covered });
}

const CONSTANTS = `const SEATS = ${JSON.stringify(SEATS)}; const FLYING = ${JSON.stringify(FLYING)}; const FIXED = ${JSON.stringify(FIXED)};
const SECTIONS_WITH_FIXED_WING = ${JSON.stringify(SECTIONS_WITH_FIXED_WING)};`;
const FUNCTIONS = [
  CONSTANTS, ...WING_FUNCTIONS, wingFloatsBesideHermes, wrongAboutWingInCorner, sectionOf, isAtMiddleOfWindow, sitsBesideHeadingOrHermes, atProCard, besideQuestionsHeading, largeInClosing,
  seatNameOf, flyingWingInWindow, fixedWingsInSections, textsUnder, wingComesToRest, describeWing, wingAt, scrollToFixedWing, wingsInWindow,
];

const ask = (tab, call) => tab.evaluate(inPage(call, { functions: FUNCTIONS }));

export async function assertWingSitsAt(tab, stops, when) {
  const seen = [];
  for (const stop of stops) seen.push(await ask(tab, `wingAt(${JSON.stringify(stop)})`));
  assert.deepEqual(seen, stops.map((stop) => describeWing({ stop, seat: SEATS[stop], wings: [WING_AT[stop]] })), `${when}: Der Flügel sitzt nicht an seinem Platz, ist nicht der einzige oder verdeckt Text`);
}

export async function assertWingFollowsDownAndUp(tab) {
  const down = Object.keys(SEATS);
  await assertWingSitsAt(tab, down, "Hinunter, auf Englisch");
  await chooseLanguage(tab, "de");
  await assertWingSitsAt(tab, down.toReversed(), "Hinauf, auf Deutsch");
}

export async function assertWingFollowsNewHeading(tab) {
  await assertWingSitsAt(tab, ["fragen"], "Vor dem Umschalten");
  for (const lang of ["de", "en"]) {
    await chooseLanguage(tab, lang);
    await assertWingSitsAt(tab, ["fragen"], `Nach „${lang.toUpperCase()}“`);
  }
}

export async function assertOnlyFixedWings(tab) {
  for (const stop of SECTIONS_WITH_FIXED_WING) {
    await ask(tab, `scrollToFixedWing(${JSON.stringify(stop)})`);
    await tab.until(`Das Bild des festen Flügels ist geladen: ${SEATS[stop]}`, inPage("fixedWingsInSections().some((picture) => picture.naturalWidth > 0)", { functions: FUNCTIONS }));
    await ask(tab, "wingComesToRest()");
    assert.equal(await ask(tab, `wingsInWindow(${JSON.stringify(stop)})`), describeWing({ stop, seat: SEATS[stop], wings: [FIXED] }), "Hier steht nicht genau ein fester Flügel an seinem Platz");
  }
}
