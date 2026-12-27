import assert from "node:assert/strict";
import { clickByText, isShown, shownText } from "./neue-seite-im-browser.js";
import { flyingWing } from "./fluegel-im-browser.js";
import { STRINGS } from "../src/lib/i18n.js";

const MIN_FONT_PX = 9;
export const NAME_ON_BUST = "MIDAS";
const ROUNDING_PX = 1;
export const HALF = 2;
const RATING = /[★☆⭐]|\bstars?\b|\bsterne?\b|\d[.,]\d\s*(?:\/|von|out of)\s*5/iu;

export const SAFARI_GIVES_CLICKED_BUTTONS_NO_FOCUS = `addEventListener("mousedown", (event) => {
  if (!event.target.closest("button")) return;
  event.preventDefault();
  document.activeElement?.blur();
}, true);`;

export const DESKTOP_VERSION = '[data-fassung="desktop"]';

export function inScope(selector) {
  return [...document.querySelectorAll(window.scopeUnderTest)]
    .flatMap((root) => [...root.querySelectorAll(selector)])
    .filter((element) => !element.closest("[data-geschichte]") && isShown(element));
}

export function nameOf(element) {
  return element.getAttribute("aria-label") || shownText(element);
}

export function isCovered(element, box) {
  const { style } = element;
  const ownRule = style.pointerEvents;
  const letsClicksThrough = getComputedStyle(element).pointerEvents === "none";
  if (letsClicksThrough) style.pointerEvents = "auto";
  const hit = document.elementFromPoint(box.left + box.width / HALF, box.top + box.height / HALF);
  if (letsClicksThrough) style.pointerEvents = ownRule;
  return !hit || !(element.contains(hit) || hit.contains(element));
}

export function isClipped(element, box) {
  for (let parent = element; parent && parent !== document.body; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflow === "visible") continue;
    const frame = parent.getBoundingClientRect();
    if (box.left < frame.left - ROUNDING_PX || box.right > frame.right + ROUNDING_PX) return true;
    if (box.top < frame.top - ROUNDING_PX || box.bottom > frame.bottom + ROUNDING_PX) return true;
  }
  return false;
}

function measure(element, content) {
  element.scrollIntoView({ block: "center", behavior: "instant" });
  const range = document.createRange();
  range.selectNodeContents(content);
  const boxes = [...range.getClientRects()].filter((box) => box.width > 0);
  return {
    left: Math.min(...boxes.map((box) => box.left)),
    right: Math.max(...boxes.map((box) => box.right)),
    fontPx: parseFloat(getComputedStyle(element).fontSize) * (element.currentCSSZoom ?? 1) * (element.getScreenCTM?.().a ?? 1),
    outside: boxes.some((box) => box.left < -ROUNDING_PX || box.right > innerWidth + ROUNDING_PX),
    clipped: boxes.some((box) => isClipped(element, box)),
    covered: boxes.some((box) => isCovered(element, box)),
  };
}

function isOnlyForScreenReaders(element) {
  const box = element.getBoundingClientRect();
  return box.width <= ROUNDING_PX && box.height <= ROUNDING_PX;
}

function visibleTexts() {
  return inScope("*").filter((element) => !isOnlyForScreenReaders(element)).flatMap((element) =>
    [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE && node.data.trim())
      .map((node) => ({ text: node.data.replace(/\s+/g, " ").trim(), ...measure(element, node) })),
  );
}

function spokenTexts() {
  return inScope("*").flatMap((element) => ["aria-label", "alt"].map((name) => element.getAttribute(name)).filter(Boolean));
}

function whatIsShown() {
  return {
    texts: visibleTexts(),
    spoken: spokenTexts(),
    title: document.title,
    description: document.querySelector('meta[name="description"]').content,
    scrollWidth: document.documentElement.scrollWidth,
    viewportWidth: innerWidth,
  };
}

export function focusLook(element) {
  const { outlineStyle, boxShadow } = getComputedStyle(element);
  return `${outlineStyle} ${boxShadow}`;
}

function controls() {
  return inScope("a[href], button, input, summary, [tabindex='0']").map((element) => ({
    name: nameOf(element),
    look: focusLook(element),
  }));
}

function focused() {
  const element = document.activeElement;
  if (!element || element === document.body) return null;
  return { name: nameOf(element), look: focusLook(element), inside: Boolean(element.closest(window.scopeUnderTest)), inStory: Boolean(element.closest("[data-geschichte]")) };
}

const IN_PAGE = [flyingWing, isShown, shownText, inScope, nameOf, isCovered, isClipped, measure, isOnlyForScreenReaders, visibleTexts, spokenTexts, whatIsShown, focusLook, controls, focused];

export function inPage(call, { scope = DESKTOP_VERSION, functions = [] } = {}) {
  return `(() => {
    window.scopeUnderTest = ${JSON.stringify(scope)};
    const ROUNDING_PX = ${ROUNDING_PX};
    const HALF = ${HALF};
    ${[...IN_PAGE, ...functions].map(String).join("\n")}
    return ${call};
  })()`;
}

function placeOfAmount(cards, amount) {
  const holds = (node) => node.data.replace(/\s+/g, " ").trim() === amount;
  for (const card of cards.filter(isShown)) {
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      if (!holds(walker.currentNode) || !isShown(walker.currentNode.parentElement)) continue;
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      const boxes = [...range.getClientRects()].filter((box) => box.width > 0);
      const frame = card.getBoundingClientRect();
      const inside = (box) => box.left >= frame.left && box.right <= frame.right && box.top >= frame.top && box.bottom <= frame.bottom;
      return { amount, lines: new Set(boxes.map((box) => box.top)).size, insideCard: boxes.every(inside) };
    }
  }
  return { amount, lines: 0, insideCard: false };
}

export async function assertAmountsFit(tab, { cards, amounts, where }) {
  const seen = await tab.evaluate(`(() => {
    ${[isShown, placeOfAmount].map(String).join("\n")}
    const cards = [...document.querySelectorAll(${JSON.stringify(cards)})];
    return ${JSON.stringify(amounts)}.map((amount) => placeOfAmount(cards, amount));
  })()`);
  const expected = amounts.map((amount) => ({ amount, lines: 1, insideCard: true }));
  assert.deepEqual(seen, expected, `${where}: Der Betrag steht nicht auf genau einer Zeile innerhalb seiner Tarifkarte (0 Zeilen heißt: keine sichtbare Karte nennt ihn)`);
}

export function assertReadable(seen, where) {
  assert.ok(seen.scrollWidth <= seen.viewportWidth, `${where}: Seite läuft seitlich über (${seen.scrollWidth} px bei ${seen.viewportWidth} px)`);
  const having = (problem) => seen.texts.filter(problem).map((entry) => entry.text);
  assert.deepEqual(having((entry) => entry.outside), [], `${where}: Text ragt seitlich aus dem Fenster`);
  assert.deepEqual(having((entry) => entry.clipped), [], `${where}: Text ist abgeschnitten`);
  assert.deepEqual(having((entry) => entry.covered), [], `${where}: Text ist verdeckt`);
  assert.deepEqual(having((entry) => entry.fontPx < MIN_FONT_PX && entry.text !== NAME_ON_BUST), [], `${where}: Text ist kleiner als ${MIN_FONT_PX} px`);
}

function wordsOf(lang) {
  const parts = Object.values(STRINGS[lang]).flat().map((part) => part?.text ?? part);
  return new Set(parts.filter((part) => typeof part === "string").map((part) => part.replace(/\s+/g, " ").trim()));
}

export function assertOnlyLanguage(seen, lang, names) {
  const known = wordsOf(lang);
  const shown = [...seen.texts.map((entry) => entry.text), ...seen.spoken];
  const strange = shown.filter((text) => !known.has(text) && !names.includes(text));
  assert.deepEqual(strange, [], `Nach dem Umschalten auf „${lang}“ stehen Texte da, die nicht aus STRINGS.${lang} kommen`);
}

export function assertNothingForbidden(seen, lang) {
  for (const text of [...seen.texts.map((entry) => entry.text), ...seen.spoken, ...(seen.cards ?? []).map((card) => card.text), seen.title, seen.description]) {
    assert.doesNotMatch(text, RATING, `Die Seite (${lang}) nennt eine Bewertung oder Sterne`);
  }
}

export function named(label) {
  const candidates = inScope("a, button");
  return candidates.findLast((element) => element.getAttribute("aria-label") === label || shownText(element).startsWith(label));
}

export function withPromptAllowedToBeShortened(seen, lang) {
  const prompt = STRINGS[lang]["vb.auftrag"];
  const texts = seen.texts.map((entry) => (entry.text === prompt ? { ...entry, outside: false, clipped: false, covered: false } : entry));
  return { ...seen, texts };
}

export async function assertCardWalk(tab, ask) {
  const names = (await ask("controls()")).map(({ name }) => name);
  for (const name of ["Claude", "ChatGPT"]) assert.ok(names.some((candidate) => candidate.startsWith(name)), `In der Karte fehlt „${name}“`);
  await assertTabReachesEverything(tab, ask);
}

export async function assertTabReachesEverything(tab, ask) {
  const names = (await ask("controls()")).map(({ name }) => name);
  const focusedLook = new Map();
  const restingLook = new Map();
  for (let step = 0; step <= names.length + 1; step += 1) {
    const current = await ask("focused()");
    for (const { name, look } of await ask("controls()")) (name === current?.name ? focusedLook : restingLook).set(name, look);
    await tab.press("Tab");
  }
  assert.deepEqual(names.filter((name) => !focusedLook.has(name)), [], "Mit Tab in der Karte nicht erreichbar");
  assert.deepEqual(names.filter((name) => focusedLook.get(name) === restingLook.get(name)), [], "Zeigt in der Karte den Fokus nicht");
}

export function holderOf(text) {
  const says = (element) => element.textContent.replace(/\s+/g, " ").includes(text);
  const holders = [...document.querySelector(window.scopeUnderTest).querySelectorAll("*")].filter((element) => says(element) && ![...element.children].some(says));
  return holders.find(isShown) ?? holders[0];
}

export function isInWindow(element) {
  const box = element.getBoundingClientRect();
  return box.top >= -ROUNDING_PX && box.left >= -ROUNDING_PX && box.bottom <= innerHeight + ROUNDING_PX && box.right <= innerWidth + ROUNDING_PX;
}

export function notSeen(texts) {
  return texts.filter((text) => {
    const holder = holderOf(text);
    return !isShown(holder) || !isInWindow(holder) || isCovered(holder, holder.getBoundingClientRect());
  });
}

export function placesInDrawing() {
  const origin = document.querySelector(window.scopeUnderTest).getBoundingClientRect();
  return [...document.querySelector(window.scopeUnderTest).querySelectorAll("svg *")].map((part) => {
    const box = part.getBoundingClientRect();
    const drawn = box.width > 0 || box.height > 0;
    return drawn ? { left: box.left - origin.left, top: box.top - origin.top } : { left: 0, top: 0 };
  });
}

export function picture() {
  const section = document.querySelector(window.scopeUnderTest);
  const origin = section.getBoundingClientRect();
  return [...section.querySelectorAll("svg *")].map((part) => {
    if (!isShown(part)) return null;
    const box = part.getBoundingClientRect();
    return { left: box.left - origin.left, top: box.top - origin.top, right: box.right - origin.left, bottom: box.bottom - origin.top };
  });
}

export function differencesFrom(expected) {
  const section = document.querySelector(window.scopeUnderTest);
  const parts = section.querySelectorAll("svg *");
  return picture().flatMap((box, index) => {
    const wanted = expected[index];
    const name = describePart(parts[index]);
    if (!box || !wanted) return box === wanted ? [] : [`${box ? "zu viel" : "fehlt"}: ${name}`];
    const offPx = Math.max(...Object.keys(wanted).map((side) => Math.abs(box[side] - wanted[side])));
    return offPx > ROUNDING_PX ? [`an anderer Stelle: ${name}`] : [];
  });
}

function describePart(part) {
  const tag = part.cloneNode();
  const text = part.children.length ? "" : part.textContent.trim();
  return `${tag.outerHTML} ${text}`.trim();
}

export function watchTurning() {
  const finished = picture();
  const uprightWidth = innerWidth;
  const differences = new Set();
  window.turning = { wasTurned: false, framesAfterwards: 0, differences: [] };
  const look = () => {
    if (innerWidth !== uprightWidth) window.turning.wasTurned = true;
    else if (window.turning.wasTurned) {
      window.turning.framesAfterwards += 1;
      differencesFrom(finished).forEach((difference) => differences.add(difference));
      window.turning.differences = [...differences];
    }
    requestAnimationFrame(look);
  };
  look();
}

export const TURNING_FUNCTIONS = [picture, describePart, differencesFrom, watchTurning];

export function wingFloatsBesideHermes() {
  const LOWEST_AT = 0.7;
  const hermes = inScope('use[href$="hm-figur"]')[0].getBoundingClientRect();
  const isShownPicture = (picture) => picture.naturalWidth > 0 && picture.checkVisibility({ visibilityProperty: true });
  const fixedWings = inScope('img[src*="reel-fluegel"]').filter(isShownPicture).map((picture) => picture.getBoundingClientRect());
  const touches = (wing, box) => wing.left < box.right && wing.right > box.left && wing.top < box.bottom && wing.bottom > box.top;
  const words = inScope("text").map((text) => text.getBoundingClientRect());
  return [...fixedWings, flyingWing()].filter(Boolean).some((wing) => {
    const isFree = wing.left >= 0 && wing.right <= innerWidth && ![hermes, ...words].some((box) => touches(wing, box));
    const isClose = wing.left - hermes.right < hermes.width / HALF && hermes.left - wing.right < hermes.width && hermes.top - wing.bottom < hermes.height / HALF;
    return isFree && isClose && wing.bottom < hermes.top + hermes.height * LOWEST_AT;
  });
}

export function wrongAboutWingInCorner() {
  const RIGHT_PART = 0.67;
  const isShownPicture = (candidate) => candidate.naturalWidth > 0 && candidate.checkVisibility({ visibilityProperty: true });
  const wing = inScope('img[src*="reel-fluegel"]').find(isShownPicture)?.getBoundingClientRect() ?? flyingWing();
  if (!wing) return ["kein Flügel zu sehen"];
  const section = document.querySelector(window.scopeUnderTest).getBoundingClientRect();
  const hermes = inScope('use[href$="hm-figur"]')[0].getBoundingClientRect();
  const linesOf = (element) => {
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const lines = [];
    while (texts.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(texts.currentNode);
      lines.push(...range.getClientRects());
    }
    return lines;
  };
  const touches = (box) => wing.left < box.right && wing.right > box.left && wing.top < box.bottom && wing.bottom > box.top;
  const wrong = {
    "nicht im rechten Drittel": (wing.left + wing.right) / HALF < section.left + section.width * RIGHT_PART,
    "nicht ganz über Hermes’ Kopfhöhe": wing.bottom > hermes.top,
    "ragt aus dem Abschnitt": wing.top < section.top || wing.right > section.right,
  };
  const covered = inScope("h2, p, button, svg text").filter((element) => linesOf(element).some(touches));
  return [...Object.keys(wrong).filter((fault) => wrong[fault]), ...covered.map((element) => `berührt „${element.textContent.trim()}“`)];
}

export async function chooseLanguage(tab, lang) {
  assert.ok(await tab.evaluate(clickByText("footer button", lang.toUpperCase())), `Im Fuß fehlt der Knopf „${lang.toUpperCase()}“`);
  await tab.settle();
}

export function sceneStops() {
  const SCENES = 6;
  const story = [...document.querySelectorAll("[data-geschichte]")].find((candidate) => candidate.checkVisibility());
  const [stage, front] = ["buehne", "vorn"].map((part) => story.querySelector(`[data-teil="${part}"]`));
  const first = scrollY + story.getBoundingClientRect().top + front.offsetTop;
  const length = story.offsetHeight - stage.offsetHeight;
  return Array.from({ length: SCENES }, (empty, index) => Math.round(first + (index * length) / (SCENES - 1)));
}

export async function scrollToSection(tab, id) {
  assert.ok(await tab.evaluate(`Boolean(document.getElementById(${JSON.stringify(id)})?.checkVisibility())`), `Die Startseite hat keinen sichtbaren Abschnitt mit dem Sprungziel #${id}`);
  await tab.evaluate(`document.getElementById(${JSON.stringify(id)}).scrollIntoView({ behavior: "instant", block: "start" })`);
  await tab.settle();
}

export async function scrollThrough(tab, id) {
  const STEP_PX = 20;
  await tab.evaluate(`(async () => {
    const twoFrames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const { top, bottom } = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();
    const end = scrollY + bottom;
    for (let place = scrollY + top - innerHeight; place <= end; place += ${STEP_PX}) {
      scrollTo({ top: place, behavior: "instant" });
      await twoFrames();
    }
  })()`);
}
