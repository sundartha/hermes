import assert from "node:assert/strict";
import { isShown } from "./neue-seite-im-browser.js";
import { HALF, inPage } from "./startseite-im-browser.js";

const NO_CARD = "In der sichtbaren Geschichte steht keine Anrufkarte aus src/ui/widgets/call";

export const DESKTOP = Object.freeze({ width: 1440, height: 900 });
export const PHONE = Object.freeze({ width: 390, height: 844 });
export const TAVERN = 2;
export const SENATE = 3;
const LAST_SCENE = 5;

export const STORY_CLOCK = `(() => {
  const FRAME_MS = 33;
  const STORY_FRAMES_PER_FRAME = 12;
  const nextFrame = requestAnimationFrame.bind(window);
  const [waiting, timers] = [new Map(), new Map()];
  let [time, card, ticket] = [0, "", 0];
  window.storyHoldsWhen = () => false;
  window.storyHolds = false;
  performance.now = () => time;
  window.requestAnimationFrame = (draw) => {
    ticket += 1;
    waiting.set(ticket, draw);
    return ticket;
  };
  window.cancelAnimationFrame = (cancelled) => waiting.delete(cancelled);
  window.setTimeout = (run, delay = 0, ...values) => {
    ticket += 1;
    timers.set(ticket, { due: time + delay, run: () => run(...values) });
    return ticket;
  };
  window.clearTimeout = (cancelled) => { timers.delete(cancelled); };
  const drawStory = () => {
    if (!window.storyHolds) time += FRAME_MS;
    for (const [id, { due, run }] of [...timers]) if (due <= time && timers.delete(id)) run();
    const draws = [...waiting.values()];
    waiting.clear();
    for (const draw of draws) draw(time);
    const place = [...document.querySelectorAll('[data-teil="hermes-fenster"]')].map((element) => element.style.transform).join();
    window.storyHolds ||= window.storyHoldsWhen() && place === card;
    card = place;
  };
  const tick = () => {
    for (let frame = 0; frame < STORY_FRAMES_PER_FRAME; frame += 1) drawStory();
    nextFrame(tick);
  };
  nextFrame(tick);
})();`;

export function shownCard() {
  return [...document.querySelectorAll("[data-geschichte] *")].map((element) => element.shadowRoot?.querySelector(".w")).find((card) => card && isShown(card)) ?? null;
}

function spokenText(line) {
  const nodes = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let text = "";
  while (nodes.nextNode()) if (isShown(nodes.currentNode.parentElement)) text += nodes.currentNode.data;
  return text.replace(/\s+/gu, " ").trim();
}

function textsOnCard() {
  const card = shownCard();
  if (!card) return null;
  const lines = [...card.querySelectorAll("[data-fach] > *")];
  const texts = lines.map(spokenText).filter(Boolean);
  const nodes = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
  while (nodes.nextNode()) {
    const { data, parentElement } = nodes.currentNode;
    const text = data.replace(/\s+/gu, " ").trim();
    if (text && isShown(parentElement) && !lines.some((line) => line.contains(parentElement))) texts.push(text);
  }
  return texts;
}

function scrollStoryTo(share) {
  const story = [...document.querySelectorAll("[data-geschichte]")].find((candidate) => candidate.checkVisibility());
  const [front, stage] = ["vorn", "buehne"].map((part) => story.querySelector(`[data-teil="${part}"]`));
  const start = scrollY + story.getBoundingClientRect().top + front.offsetTop;
  scrollTo({ top: start + share * (story.offsetHeight - stage.offsetHeight), behavior: "instant" });
}

export const askCard = (tab, call, functions = []) => tab.evaluate(inPage(call, { functions: [shownCard, spokenText, textsOnCard, scrollStoryTo, ...functions] }));
export const cardExpression = inPage("shownCard()", { functions: [shownCard] });
export const readCard = (tab) => askCard(tab, "textsOnCard()");

export const goToScene = (tab, scene) => askCard(tab, `scrollStoryTo(${scene / LAST_SCENE})`);

export const letStoryRun = (tab) => tab.evaluate("window.storyHoldsWhen = () => false; window.storyHolds = false;");

const TITLE_IS_READABLE = `(${isShown})(document.querySelector('[data-geschichte] [data-teil="titel"] h2'))`;
export const untilTitleIsReadable = (tab) => tab.until("Der Titel steht da", TITLE_IS_READABLE);

export async function rewindStory(tab) {
  await letStoryRun(tab);
  await untilTitleIsReadable(tab);
}

export const holdStoryWhen = (tab, condition) => tab.evaluate(`window.storyHolds = false; window.storyHoldsWhen = () => ${condition};`);
export const untilStoryHolds = (tab, what) => tab.until(what, "window.storyHolds");

export async function assertCardShows(tab, { shows, hides = [] }, situation) {
  const asExpected = `((texts) => texts && ${JSON.stringify(shows)}.every((text) => texts.includes(text)) && !${JSON.stringify(hides)}.some((text) => texts.includes(text)))(textsOnCard())`;
  await holdStoryWhen(tab, inPage(asExpected, { functions: [shownCard, spokenText, textsOnCard] }));
  await untilStoryHolds(tab, situation).catch(() => null);
  const texts = await readCard(tab);
  assert.ok(texts, `${situation}: ${NO_CARD}`);
  const difference = { "fehlt": shows.filter((text) => !texts.includes(text)), "zu viel": hides.filter((text) => texts.includes(text)) };
  assert.deepEqual(difference, { "fehlt": [], "zu viel": [] }, `${situation}: Auf der Karte steht ${JSON.stringify(texts)}, erwartet ist ${JSON.stringify(shows)} ohne ${JSON.stringify(hides)}`);
}

export function whenCardRests() {
  const RESTING_FRAMES = 10;
  const place = () => JSON.stringify(shownCard()?.getBoundingClientRect());
  return new Promise((done) => {
    let [last, frames] = [place(), 0];
    const look = () => {
      const now = place();
      frames = now === last ? frames + 1 : 0;
      last = now;
      if (frames >= RESTING_FRAMES) done();
      else requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
}

function isPainted(element) {
  if (element.matches("img, canvas, svg *")) return true;
  if ([...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim())) return true;
  const { backgroundColor, backgroundImage } = getComputedStyle(element);
  return backgroundImage !== "none" || !/^(?:transparent|rgba\(.*, 0\))$/u.test(backgroundColor);
}

function letClicksHitEverything(host) {
  const rules = new CSSStyleSheet();
  rules.replaceSync("* { pointer-events: auto !important; }");
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, rules];
  host.closest("[inert]")?.toggleAttribute("inert", false);
}

function pointsOnText(wanted) {
  const STEP_PX = 4;
  const nodes = document.createTreeWalker(shownCard(), NodeFilter.SHOW_TEXT);
  const isWanted = ({ data }) => data.replace(/\s+/gu, " ").trim() === wanted;
  while (nodes.nextNode()) if (isWanted(nodes.currentNode)) break;
  const range = document.createRange();
  range.selectNodeContents(nodes.currentNode);
  const points = [];
  for (const line of range.getClientRects()) {
    for (let left = line.left + 1; left < line.right; left += STEP_PX) {
      for (let top = line.top + 1; top < line.bottom; top += STEP_PX) points.push([left, top]);
    }
  }
  return points;
}

async function whatCovers(texts) {
  await whenCardRests();
  const { host } = shownCard().getRootNode();
  letClicksHitEverything(host);
  const found = texts.flatMap(pointsOnText).flatMap(([left, top]) => {
    const layers = document.elementsFromPoint(left, top);
    if (!layers.includes(host)) return ["der Rand des Bildes"];
    const inFront = layers.slice(0, layers.indexOf(host)).filter((layer) => isShown(layer) && isPainted(layer));
    return inFront.map((layer) => layer.cloneNode().outerHTML);
  });
  return [...new Set(found)];
}

export const whatCoversOnCard = (tab, texts) => askCard(tab, `whatCovers(${JSON.stringify(texts)})`, [whenCardRests, isPainted, letClicksHitEverything, pointsOnText, whatCovers]);

const FRAME_MS = 16;
const FAST_FORWARD = 8;

export const EVERY_FRAME_TAKES_16_MS = `(() => {
  const [realFrame, timers] = [window.requestAnimationFrame.bind(window), new Map()];
  let [now, lastFrame, lastTimer] = [performance.now(), 0, 0];
  window.timersWait = false;
  window.fastForward = false;
  const beginFrame = (frame) => {
    if (frame === lastFrame) return;
    [lastFrame, now] = [frame, now + ${FRAME_MS} * (window.fastForward ? ${FAST_FORWARD} : 1)];
    if (window.timersWait) return;
    for (const [id, { due, run }] of [...timers]) if (due <= now && timers.delete(id)) run();
  };
  const everyFrame = (frame) => { realFrame(everyFrame); beginFrame(frame); };
  realFrame(everyFrame);
  performance.now = () => now;
  window.requestAnimationFrame = (run) => realFrame((frame) => { beginFrame(frame); run(now); });
  window.setTimeout = (run, delay = 0, ...values) => {
    lastTimer += 1;
    timers.set(lastTimer, { due: now + delay, run: () => run(...values) });
    return lastTimer;
  };
  window.clearTimeout = (id) => { timers.delete(id); };
})();`;

function keepScrolling({ stepPx, everyFrames }) {
  const STEPS_PER_DIRECTION = 10;
  let frame = 0;
  window.stillScrolling = true;
  const next = () => {
    if (!window.stillScrolling) return;
    if (frame % everyFrames === 0) {
      const down = Math.floor(frame / everyFrames / STEPS_PER_DIRECTION) % HALF === 0;
      scrollBy({ top: down ? stepPx : -stepPx, behavior: "instant" });
    }
    frame += 1;
    requestAnimationFrame(next);
  };
  next();
}

export const scrollsFromLoad = (pace) =>
  `addEventListener("DOMContentLoaded", () => { ${inPage(`keepScrolling(${JSON.stringify(pace)})`, { functions: [keepScrolling] })}; });`;

function framesLater(count) {
  return new Promise((done) => {
    const next = (left) => (left === 0 ? done(null) : requestAnimationFrame(() => next(left - 1)));
    next(count);
  });
}

function wingOffsetPx(card) {
  const WING_CENTER_AT_LEFT_PX = 28;
  const HALF_OF_WING = 0.5;
  const row = card.querySelector(".verbindung");
  const { left, width } = row.getBoundingClientRect();
  const wing = (card.querySelector("canvas") ?? card.querySelector("[data-wing] img")).getBoundingClientRect();
  return (wing.left + wing.width * HALF_OF_WING - left) / (width / row.clientWidth) - WING_CENTER_AT_LEFT_PX;
}

function wingPlace(card) {
  const NEAR_PX = 10;
  const BUST_BEFORE_END_OF_ROW_PX = 132;
  const offset = wingOffsetPx(card);
  if (Math.abs(offset) <= NEAR_PX) return "links";
  const bust = card.querySelector(".verbindung").clientWidth - BUST_BEFORE_END_OF_ROW_PX;
  return Math.abs(offset - bust) <= NEAR_PX ? "bei der Büste" : "unterwegs";
}

function edgesOfPicture(picture) {
  const VISIBLE_FROM = 60;
  const RGBA = 4;
  const [width, height] = [picture.naturalWidth ?? picture.width, picture.naturalHeight ?? picture.height];
  const pen = Object.assign(document.createElement("canvas"), { width, height }).getContext("2d");
  pen.drawImage(picture, 0, 0);
  const { data } = pen.getImageData(0, 0, width, height);
  const columns = [...data].flatMap((value, place) => (place % RGBA === RGBA - 1 && value > VISIBLE_FROM ? [Math.floor(place / RGBA) % width] : []));
  const [from, to] = columns.reduce(([least, most], column) => [Math.min(least, column), Math.max(most, column)], [width, 0]);
  const box = picture.getBoundingClientRect();
  return { left: box.left + (from / width) * box.width, right: box.left + (to / width) * box.width };
}

function gapsOfLine() {
  const card = cardOfStory();
  const row = card.querySelector(".verbindung");
  const pxOfCard = (px) => Math.round(px / (row.getBoundingClientRect().width / row.clientWidth));
  const [line, wing, bust] = [card.querySelector(".track").getBoundingClientRect(), edgesOfPicture(card.querySelector("canvas")), card.querySelector("[data-bueste]").getBoundingClientRect()];
  const isBesideBust = wingPlace(card) === "bei der Büste";
  return isBesideBust
    ? { "Rand bis Strich": pxOfCard(line.left - row.getBoundingClientRect().left), "Strich bis Flügel": pxOfCard(wing.left - line.right) }
    : { "Flügel bis Strich": pxOfCard(line.left - wing.right), "Strich bis Büste": pxOfCard(bust.left - line.right) };
}

function cardOfStory() {
  const story = [...document.querySelectorAll("[data-geschichte]")].find((candidate) => candidate.checkVisibility());
  return [...story.querySelectorAll("*")].map((element) => element.shadowRoot?.querySelector(".w")).find(Boolean);
}

function recordWingWay() {
  window.wingWay = [];
  const look = () => {
    const place = wingPlace(cardOfStory());
    if (window.wingWay.at(-1) !== place) window.wingWay.push(place);
    requestAnimationFrame(look);
  };
  look();
}

function recordTray() {
  window.trayWay = [];
  const look = () => {
    const lines = [...shownCard().querySelectorAll("[data-fach] > *")];
    const text = lines.map(spokenText).filter(Boolean).join(": ");
    if (window.trayWay.at(-1) !== text) window.trayWay.push(text);
    requestAnimationFrame(look);
  };
  look();
}

function wingPicture() {
  const card = shownCard();
  const parts = [...card.querySelectorAll("[data-wing], [data-wing] *")].map((part) => getComputedStyle(part).transform);
  const canvas = card.querySelector("canvas");
  return [canvas?.toDataURL(), canvas && getComputedStyle(canvas).transform, ...parts].join();
}

function lightsPicture() {
  return [...shownCard().querySelectorAll(".glow")].map((light) => {
    const { transform, left } = getComputedStyle(light);
    return `${transform} ${left}`;
  }).join();
}

async function differentPictures(frames) {
  const [wing, lights] = [new Set(), new Set()];
  for (let frame = 0; frame < frames; frame += 1) {
    wing.add(wingPicture());
    lights.add(lightsPicture());
    await framesLater(1);
  }
  return { "Flügel": wing.size, "Lichter": lights.size };
}

function wingIsVisible() {
  const card = shownCard();
  const canvas = card.querySelector("canvas");
  const pixels = canvas?.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data ?? [];
  return pixels.some((value) => value > 0) || isShown(card.querySelector("[data-wing] img"));
}

function resultIsOpaque() {
  for (let element = shownCard().querySelector("[data-fach]"); element; element = element.parentElement) {
    if (getComputedStyle(element).opacity !== "1") return false;
  }
  return true;
}

const MOTION = [edgesOfPicture, gapsOfLine, keepScrolling, framesLater, wingOffsetPx, wingPlace, cardOfStory, recordWingWay, recordTray, wingPicture, lightsPicture, differentPictures, wingIsVisible, resultIsOpaque];
export const askMotion = (tab, call) => askCard(tab, call, MOTION);

export const untilCard = (tab, what, condition) => tab.until(what, inPage(condition, { functions: [shownCard, ...MOTION] }));
export const untilCardReads = (tab, what, text) => tab.until(what, inPage(`textsOnCard()?.includes(${JSON.stringify(text)}) ?? false`, { functions: [shownCard, spokenText, textsOnCard] }));
export async function fastForwardUntilCardReads(tab, what, text) {
  await tab.evaluate("window.fastForward = true");
  await untilCardReads(tab, what, text);
  await tab.evaluate("window.fastForward = false");
}
export const untilCardMoves = (tab, situation) =>
  untilCard(tab, `${situation} bewegen sich Flügel und Lichter der Karte`, `differentPictures(10).then((seen) => seen["Flügel"] > 1 && seen["Lichter"] > 1)`);

export async function assertWingRests(tab, place, situation) {
  const call = "wingPlace(cardOfStory())";
  await untilCard(tab, `${situation}: Der Flügel ist ${place}`, `${call} === ${JSON.stringify(place)}`).catch(() => null);
  assert.equal(await askMotion(tab, call), place, `${situation}: Ort des Flügels`);
}
