import assert from "node:assert/strict";
import { flyingWing } from "./fluegel-im-browser.js";
import { isInSight, middleOf, WING_FUNCTIONS } from "./fluegelflug-im-browser.js";
import { isShown } from "./neue-seite-im-browser.js";
import { chooseLanguage, HALF, inPage, wrongAboutWingInCorner } from "./startseite-im-browser.js";

const FLYING = "der fliegende";
const FIXED = "ein fester";
const STORY = "geschichte";
const NOT_SEEN = "Flügel nicht zu sehen";
const NO_WING = "kein Flügel zu sehen";
const CUT_OFF = "Flügel am Rand angeschnitten";

const SEATS = Object.freeze({
  loslegen: "im Ablauf oben rechts",
  schutz: "im Schutz oben rechts",
  preise: "frei über der Karte Pro, hochkant neben der Überschrift",
  fragen: "oben rechts über den Fragen",
  wuensche: "oben rechts über dem Zettel für Wünsche",
  schluss: "groß im Schluss",
});
const SECTIONS_WITH_FIXED_WING = ["loslegen", "schutz", "schluss"];

function sectionOf(stop) {
  const version = [...document.querySelectorAll("[data-fassung]")].find((element) => element.checkVisibility());
  if (stop === STORY) return version.querySelector("[data-geschichte]");
  return stop === "schluss" ? version.querySelector(":scope > :last-child") : version.querySelector(`[data-anker="${stop}"]`);
}

function isAtMiddleOfWindow(stop) {
  const { top, bottom } = sectionOf(stop).getBoundingClientRect();
  return top <= innerHeight / HALF && bottom >= innerHeight / HALF;
}

function sitsInCorner(stop) {
  window.scopeUnderTest = `[data-fassung="desktop"] [data-anker="${stop}"]`;
  return isAtMiddleOfWindow(stop) && wrongAboutWingInCorner().length === 0;
}

function besidePlansHeadingOrAboveProCard(wing) {
  const SHADOW_PER_WIDTH = 0.12;
  const [starter, pro] = [...sectionOf("preise").querySelectorAll(".tarif")].map((card) => card.getBoundingClientRect());
  const isStacked = pro.top > starter.bottom;
  const { left, right, top } = isStacked ? starter : pro;
  const middle = middleOf(wing).left;
  const isAbove = wing.bottom + SHADOW_PER_WIDTH * wing.width < top && wing.top > sectionOf("preise").getBoundingClientRect().top;
  const isCloseToCard = wing.bottom > top - wing.height / HALF;
  const headingEnds = [...sectionOf("preise").querySelector("h2").childNodes].map((part) => {
    const words = document.createRange();
    words.selectNodeContents(part);
    return words.getBoundingClientRect().right;
  });
  const isRightOfHeading = wing.left > Math.max(...headingEnds);
  return middle > left && middle < right && isAbove && (isRightOfHeading || isCloseToCard);
}

function atQuestions(wing) {
  const list = sectionOf("fragen").querySelector("details").parentElement.getBoundingClientRect();
  const isInRightHalf = middleOf(wing).left > (list.left + list.right) / HALF && wing.right < innerWidth;
  return isInRightHalf && wing.bottom < list.top && wing.top > sectionOf("fragen").getBoundingClientRect().top;
}

function aboveWishNote(wing) {
  const note = sectionOf("wuensche").querySelector("form").parentElement.getBoundingClientRect();
  const isInRightHalf = middleOf(wing).left > (note.left + note.right) / HALF && wing.right < innerWidth;
  return isInRightHalf && wing.bottom < note.top && wing.top > sectionOf("wuensche").getBoundingClientRect().top;
}

function largeInClosing(wing) {
  const LARGE = 1.5;
  const section = sectionOf("schluss").getBoundingClientRect();
  const heading = sectionOf("schluss").querySelector("h2");
  const isInside = wing.top > section.top && wing.bottom < section.bottom;
  return isInside && wing.height > LARGE * parseFloat(getComputedStyle(heading).fontSize);
}

function seatNameOf(wing) {
  if (!wing) return NO_WING;
  const sits = {
    loslegen: () => sitsInCorner("loslegen"),
    schutz: () => sitsInCorner("schutz"),
    preise: () => besidePlansHeadingOrAboveProCard(wing),
    fragen: () => atQuestions(wing),
    wuensche: () => aboveWishNote(wing),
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

async function wingPlaceIn(stop) {
  sectionOf(stop).scrollIntoView({ block: "start", behavior: "instant" });
  await wingComesToRest();
  const { left, top, width } = flyingWingInWindow();
  return { left, top: top - sectionOf(stop).getBoundingClientRect().top, width };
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

function isCutOff(shown) {
  const MOSTLY = 0.8;
  const whole = flyingWing();
  return shown.width * shown.height < MOSTLY * whole.width * whole.height;
}

function watchWay(narrowestPx) {
  const FRAMES_IN_A_ROW = 2;
  const MESSAGES_UNTIL_WING_IS_MOVED = 2;
  const way = { frames: 0, stop: false, lasting: [] };
  const row = new Map();
  const frameDone = new MessageChannel();
  const look = () => {
    const wing = flyingWingInWindow();
    const isSeen = wing && wing.width >= narrowestPx;
    const seen = isSeen ? [...new Set(textsUnder(wing))].map((text) => `verdeckt „${text}“`) : [NOT_SEEN];
    if (isSeen && isCutOff(wing)) seen.push(CUT_OFF);
    for (const known of [...row.keys()]) if (!seen.includes(known)) row.delete(known);
    for (const what of seen) row.set(what, (row.get(what) ?? 0) + 1);
    way.lasting.push(...seen.filter((what) => row.get(what) === FRAMES_IN_A_ROW));
    way.frames += 1;
    if (!way.stop) requestAnimationFrame(afterPageHasMovedWing);
  };
  let rounds = 0;
  const afterPageHasMovedWing = () => {
    rounds = 0;
    frameDone.port2.postMessage(null);
  };
  frameDone.port1.onmessage = () => {
    rounds += 1;
    if (rounds < MESSAGES_UNTIL_WING_IS_MOVED) frameDone.port2.postMessage(null);
    else look();
  };
  window.way = way;
  afterPageHasMovedWing();
}

function facesUnder(wing) {
  const FACE = { left: 0.35, right: 0.62, top: 0.2, bottom: 0.7 };
  const isSilhouette = (bust) => getComputedStyle(bust).filter.includes("brightness(0)") || getComputedStyle(bust.parentElement).filter.includes("brightness(0)");
  const busts = [...sectionOf(STORY).querySelectorAll('img[src*="bueste"]')].filter((bust) => isShown(bust) && !isSilhouette(bust));
  return busts.filter((bust) => {
    const { left, top, width, height } = bust.getBoundingClientRect();
    const face = { left: left + FACE.left * width, right: left + FACE.right * width, top: top + FACE.top * height, bottom: top + FACE.bottom * height };
    return wing.left < face.right && wing.right > face.left && wing.top < face.bottom && wing.bottom > face.top && flyingWing({ inside: face });
  }).map((bust) => bust.src.split("bueste-").at(-1));
}

function watchFaces() {
  const way = { frames: 0, stop: false, covered: [] };
  const look = () => {
    const wing = flyingWingInWindow();
    if (wing) way.covered.push(...facesUnder(wing));
    way.frames += 1;
    if (!way.stop) requestAnimationFrame(look);
  };
  window.faces = way;
  look();
}

function watchExits() {
  const MOSTLY_IN = 0.6;
  const MOSTLY_OUT = 0.35;
  const way = { frames: 0, stop: false, exits: 0 };
  let isOut = false;
  const look = () => {
    const [shown, whole] = [flyingWingInWindow(), flyingWing()];
    const part = shown ? shown.width / whole.width : 0;
    if (!isOut && part < MOSTLY_OUT) way.exits += 1;
    if (part < MOSTLY_OUT || part > MOSTLY_IN) isOut = part < MOSTLY_OUT;
    way.frames += 1;
    if (!way.stop) requestAnimationFrame(look);
  };
  window.exits = way;
  look();
}

function isAtEndOfStory() {
  return Math.abs(sectionOf(STORY).getBoundingClientRect().bottom - innerHeight) <= 1;
}

async function goToEndOfStory() {
  const story = sectionOf(STORY).getBoundingClientRect();
  scrollTo({ top: scrollY + story.bottom - innerHeight, behavior: "instant" });
  await wingComesToRest();
}

function wrongAboutWingOnTitle() {
  const MOST_OFF_MIDDLE = 0.02;
  const SMALLEST_PER_LETTER = 0.7;
  const wing = flyingWingInWindow();
  if (!wing) return [NOT_SEEN];
  const lineOf = (selector) => {
    const range = document.createRange();
    range.selectNodeContents(sectionOf(STORY).querySelector(selector));
    return range.getBoundingClientRect();
  };
  const [opening, name] = [lineOf('[data-teil="titel"] p'), sectionOf(STORY).querySelector('[data-teil="titel"] h2 > span')];
  const wrong = {
    "nicht in der Mitte": Math.abs(middleOf(wing).left - document.documentElement.clientWidth / HALF) > MOST_OFF_MIDDLE * innerWidth,
    "nicht frei über der Schrift": wing.bottom >= opening.top,
    "oben angeschnitten": wing.top <= 0,
    "zu klein für die Schrift": wing.height < SMALLEST_PER_LETTER * parseFloat(getComputedStyle(name).fontSize),
  };
  return Object.keys(wrong).filter((fault) => wrong[fault]);
}

function wrongAboutWingOverWishHeading() {
  const MOST_OFF_MIDDLE = 0.03;
  const SMALLEST_PER_LETTER = 3;
  const wing = flyingWingInWindow();
  if (!wing) return [NOT_SEEN];
  const heading = sectionOf("wuensche").querySelector("h2");
  const place = heading.getBoundingClientRect();
  const words = document.createRange();
  words.selectNodeContents(heading);
  const wrong = {
    "nicht mittig über der Überschrift": Math.abs(middleOf(wing).left - middleOf(place).left) > MOST_OFF_MIDDLE * innerWidth,
    "nicht frei über der Überschrift": wing.bottom >= words.getBoundingClientRect().top,
    "oben angeschnitten": wing.top <= sectionOf("wuensche").getBoundingClientRect().top,
    "zu klein für die Überschrift": wing.height < SMALLEST_PER_LETTER * parseFloat(getComputedStyle(heading).fontSize),
  };
  return Object.keys(wrong).filter((fault) => wrong[fault]);
}

function isAtStop(stop) {
  const { top, bottom } = sectionOf(stop).getBoundingClientRect();
  return Math.abs(top - parseFloat(getComputedStyle(sectionOf(stop)).scrollMarginTop)) <= 1 || (stop === "schluss" && Math.round(scrollY + innerHeight) >= document.documentElement.scrollHeight - 1 && bottom > 0);
}

async function textsUnderWingUntilHeadingIsGone(section) {
  const STOPS = 12;
  const FRAMES_UNTIL_WING_HAS_CAUGHT_UP = 12;
  const start = scrollY;
  const way = sectionOf(section).querySelector("h2").getBoundingClientRect().bottom;
  const covered = [];
  for (let stop = 1; stop <= STOPS; stop += 1) {
    scrollTo({ top: start + (way * stop) / STOPS, behavior: "instant" });
    for (let frame = 0; frame < FRAMES_UNTIL_WING_HAS_CAUGHT_UP; frame += 1) await new Promise((done) => requestAnimationFrame(done));
    const wing = flyingWingInWindow();
    covered.push(...(wing ? textsUnder(wing) : [NOT_SEEN]));
  }
  return [...new Set(covered)];
}

const CONSTANTS = `const SEATS = ${JSON.stringify(SEATS)}; const FLYING = ${JSON.stringify(FLYING)}; const FIXED = ${JSON.stringify(FIXED)}; const STORY = ${JSON.stringify(STORY)}; const NOT_SEEN = ${JSON.stringify(NOT_SEEN)}; const NO_WING = ${JSON.stringify(NO_WING)}; const CUT_OFF = ${JSON.stringify(CUT_OFF)};
const SECTIONS_WITH_FIXED_WING = ${JSON.stringify(SECTIONS_WITH_FIXED_WING)};`;
const FUNCTIONS = [
  CONSTANTS, ...WING_FUNCTIONS, wrongAboutWingInCorner, sectionOf, isAtMiddleOfWindow, sitsInCorner, besidePlansHeadingOrAboveProCard, atQuestions, aboveWishNote, largeInClosing,
  seatNameOf, flyingWingInWindow, fixedWingsInSections, textsUnder, wingComesToRest, describeWing, wingAt, scrollToFixedWing, wingsInWindow, wingPlaceIn, isCutOff, watchWay, facesUnder, watchFaces, watchExits, isAtEndOfStory, goToEndOfStory, wrongAboutWingOnTitle, wrongAboutWingOverWishHeading, isAtStop, textsUnderWingUntilHeadingIsGone,
];

const ask = (tab, call) => tab.evaluate(inPage(call, { functions: FUNCTIONS }));

const expectedAt = (stop, wingless) => (wingless.includes(stop) ? { stop, seat: NO_WING, wings: [] } : { stop, seat: SEATS[stop], wings: [FLYING] });

export async function assertWingSitsAt(tab, stops, { when, wingless = [] }) {
  const seen = [];
  for (const stop of stops) seen.push(await ask(tab, `wingAt(${JSON.stringify(stop)})`));
  assert.deepEqual(seen, stops.map((stop) => describeWing(expectedAt(stop, wingless))), `${when}: Der Flügel sitzt nicht an seinem Platz, ist nicht der einzige oder verdeckt Text`);
}

export async function assertWingFollowsDownAndUp(tab, { wingless }) {
  const down = Object.keys(SEATS);
  await assertWingSitsAt(tab, down, { when: "Hinunter, auf Englisch", wingless });
  await chooseLanguage(tab, "de");
  await assertWingSitsAt(tab, down.toReversed(), { when: "Hinauf, auf Deutsch", wingless });
}

async function untilAtStop(tab, stop) {
  await tab.until(`Es geht weiter zu #${stop}`, inPage(`isAtStop(${JSON.stringify(stop)})`, { functions: FUNCTIONS }));
  await ask(tab, "wingComesToRest()");
}

async function pressSpaceTo(tab, stop) {
  await tab.press("Space");
  await untilAtStop(tab, stop);
}

export async function assertWingStaysWholeOnTheWayBack(tab, { narrowestPx, swipePx }) {
  const [, start, ...upwards] = Object.keys(SEATS).toReversed();
  await ask(tab, `wingAt(${JSON.stringify(start)})`);
  await ask(tab, `watchWay(${narrowestPx})`);
  for (const stop of upwards) {
    await tab.swipe(swipePx);
    await untilAtStop(tab, stop);
    const lasting = await tab.evaluate("window.way.lasting.splice(0)");
    assert.deepEqual(lasting.filter((what) => [NOT_SEEN, CUT_OFF].includes(what)), [], `Auf dem Rückweg zu #${stop}`);
  }
  await tab.evaluate("window.way.stop = true");
}

export async function assertWingPassesNoFaceAfterStory(tab) {
  await ask(tab, "goToEndOfStory()");
  await ask(tab, "watchFaces()");
  await pressSpaceTo(tab, "loslegen");
  assert.deepEqual(await tab.evaluate("[...new Set(window.faces.covered.splice(0))]"), [], "Auf dem Weg von der Geschichte zum Ablauf liegt der Flügel auf diesen Gesichtern");
  await tab.press("BackSpace");
  await tab.until("Es geht zurück ans Ende der Geschichte", inPage("isAtEndOfStory()", { functions: FUNCTIONS }));
  await ask(tab, "wingComesToRest()");
  const { covered, frames } = await tab.evaluate("window.faces.stop = true, window.faces");
  assert.ok(frames > 1, "Es wurde kein Bild angesehen");
  assert.deepEqual([...new Set(covered)], [], "Auf dem Rückweg liegt der Flügel auf diesen Gesichtern");
}

export async function assertWingLeavesOnceAtMostAfterStory(tab) {
  await ask(tab, "goToEndOfStory()");
  await ask(tab, "watchExits()");
  await pressSpaceTo(tab, "loslegen");
  const downwards = await tab.evaluate("window.exits.exits");
  await tab.press("BackSpace");
  await tab.until("Es geht zurück ans Ende der Geschichte", inPage("isAtEndOfStory()", { functions: FUNCTIONS }));
  await ask(tab, "wingComesToRest()");
  const { exits, frames } = await tab.evaluate("window.exits.stop = true, window.exits");
  assert.ok(frames > 1, "Es wurde kein Bild angesehen");
  assert.ok(downwards <= 1, `Zum Ablauf verlässt der Flügel das Bild ${downwards}-mal statt höchstens einmal`);
  assert.ok(exits - downwards <= 1, `Zurück zur Geschichte verlässt der Flügel das Bild ${exits - downwards}-mal statt höchstens einmal`);
}

export async function assertWingTravelsInSight(tab, { narrowestPx, wingless }) {
  await ask(tab, "goToEndOfStory()");
  await ask(tab, `watchWay(${narrowestPx})`);
  let previous = STORY;
  for (const stop of Object.keys(SEATS)) {
    await pressSpaceTo(tab, stop);
    const allowed = [previous, stop].some((end) => wingless.includes(end)) ? [NOT_SEEN, CUT_OFF] : [];
    const lasting = await tab.evaluate("window.way.lasting.splice(0)");
    assert.deepEqual(lasting.filter((what) => !allowed.includes(what)), [], `Unterwegs von #${previous} zu #${stop}`);
    previous = stop;
  }
  await tab.evaluate("window.way.stop = true");
}

export async function assertWingEvadesHeading(tab, { section, langs }) {
  for (const lang of langs) {
    await ask(tab, `wingAt(${JSON.stringify(section)})`);
    await chooseLanguage(tab, lang);
    assert.deepEqual(await ask(tab, `textsUnderWingUntilHeadingIsGone(${JSON.stringify(section)})`), [], `Auf „${lang}“ liegt der Flügel hinter #${section} auf diesen Texten`);
  }
}

export async function assertWingEntersStoryInSight(tab, { narrowestPx }) {
  await ask(tab, "wingComesToRest()");
  await ask(tab, `watchWay(${narrowestPx})`);
  await pressSpaceTo(tab, STORY);
  const lasting = await tab.evaluate("window.way.stop = true, window.way.lasting");
  assert.deepEqual(lasting.filter((what) => [NOT_SEEN, CUT_OFF].includes(what)), [], "Unterwegs vom Startbildschirm in die Geschichte");
}

export async function assertWingSitsAboveTitle(tab, langs) {
  await pressSpaceTo(tab, STORY);
  for (const lang of langs) {
    await chooseLanguage(tab, lang);
    await ask(tab, "wingComesToRest()");
    assert.deepEqual(await ask(tab, "wrongAboutWingOnTitle()"), [], `Auf „${lang}“ sitzt der Flügel auf dem Titelbild falsch`);
  }
}

export async function assertWingFollowsNewHeading(tab) {
  await assertWingSitsAt(tab, ["fragen"], { when: "Vor dem Umschalten" });
  for (const lang of ["de", "en"]) {
    await chooseLanguage(tab, lang);
    await assertWingSitsAt(tab, ["fragen"], { when: `Nach „${lang.toUpperCase()}“` });
  }
}

export async function assertWingKeepsPlaceBetweenPlansAndQuestions(tab) {
  const HOVERS_PX = 8;
  const [atPlans, atList] = [await ask(tab, `wingPlaceIn("preise")`), await ask(tab, `wingPlaceIn("fragen")`)];
  const moved = Object.keys(atPlans).filter((side) => Math.abs(atPlans[side] - atList[side]) > HOVERS_PX);
  assert.deepEqual(moved, [], `Der Flügel steht bei den Tarifen anders als bei den Fragen: ${JSON.stringify({ atPlans, atList })}`);
}

export async function assertWingHoversOverWishHeading(tab, langs) {
  for (const lang of langs) {
    await chooseLanguage(tab, lang);
    await ask(tab, `wingAt("wuensche")`);
    assert.deepEqual(await ask(tab, "wrongAboutWingOverWishHeading()"), [], `Auf „${lang}“ schwebt der Flügel falsch über „Wir hören dir zu.“`);
  }
}

export async function assertWingStaysWhenPageMovesOnePx(tab, stops) {
  const HOVERS_PX = 8;
  for (const stop of stops) {
    await ask(tab, `wingAt(${JSON.stringify(stop)})`);
    const before = await ask(tab, "middleOf(flyingWingInWindow())");
    await tab.evaluate(`scrollBy({ top: -1, behavior: "instant" })`);
    await ask(tab, "wingComesToRest()");
    const after = await ask(tab, "middleOf(flyingWingInWindow())");
    const jumpedPx = Math.round(Math.hypot(after.left - before.left, after.top - before.top));
    assert.ok(jumpedPx <= HOVERS_PX, `#${stop}: Der Flügel springt um ${jumpedPx} px, erwartet sind höchstens ${HOVERS_PX} px`);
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
