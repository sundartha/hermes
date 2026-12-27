import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isShown } from "./neue-seite-im-browser.js";
import { inPage } from "./startseite-im-browser.js";

const { stuecke: STORY_PARTS } = JSON.parse(readFileSync(new URL("../src/lib/geschichte/ablauf.json", import.meta.url), "utf8"));
const NO_CARD = "In der sichtbaren Geschichte steht keine Anrufkarte aus src/ui/widgets/call";

export const DESKTOP = Object.freeze({ width: 1440, height: 900 });
export const PHONE = Object.freeze({ width: 390, height: 844 });
export const DIALING = 0.385;
export const TALKING = 0.46;
export const DONE = 0.48;

export function shownCard() {
  return [...document.querySelectorAll("[data-geschichte] *")].map((element) => element.shadowRoot?.querySelector(".w")).find((card) => card && isShown(card)) ?? null;
}

function textsOnCard() {
  const card = shownCard();
  if (!card) return null;
  const nodes = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (nodes.nextNode()) {
    const { data, parentElement } = nodes.currentNode;
    const text = data.replace(/\s+/gu, " ").trim();
    if (text && isShown(parentElement)) texts.push(text);
  }
  return texts;
}

function scrollStoryTo(share) {
  const story = [...document.querySelectorAll("[data-geschichte]")].find((candidate) => candidate.checkVisibility());
  const [front, stage] = ["vorn", "buehne"].map((part) => story.querySelector(`[data-teil="${part}"]`));
  const start = scrollY + story.getBoundingClientRect().top + front.offsetTop;
  scrollTo({ top: start + share * (story.offsetHeight - stage.offsetHeight), behavior: "instant" });
}

export const askCard = (tab, call, functions = []) => tab.evaluate(inPage(call, { functions: [shownCard, textsOnCard, scrollStoryTo, ...functions] }));
export const cardExpression = inPage("shownCard()", { functions: [shownCard] });
export const readCard = (tab) => askCard(tab, "textsOnCard()");

function shareOfScrollAt(moment) {
  const total = STORY_PARTS.reduce((sum, [, weight]) => sum + weight, 0);
  let [from, scrolled] = [0, 0];
  for (const [to, weight] of STORY_PARTS) {
    if (moment <= to) return (scrolled + (weight * (moment - from)) / (to - from)) / total;
    [from, scrolled] = [to, scrolled + weight];
  }
  return 1;
}

export async function scrollToMoment(tab, moment) {
  await askCard(tab, `scrollStoryTo(${shareOfScrollAt(moment)})`);
}

export async function assertCardShows(tab, { shows, hides = [] }, situation) {
  const asExpected = `((texts) => texts && ${JSON.stringify(shows)}.every((text) => texts.includes(text)) && !${JSON.stringify(hides)}.some((text) => texts.includes(text)))(textsOnCard())`;
  await tab.until(situation, inPage(asExpected, { functions: [shownCard, textsOnCard] })).catch(() => null);
  const texts = await readCard(tab);
  assert.ok(texts, `${situation}: ${NO_CARD}`);
  const difference = { "fehlt": shows.filter((text) => !texts.includes(text)), "zu viel": hides.filter((text) => texts.includes(text)) };
  assert.deepEqual(difference, { "fehlt": [], "zu viel": [] }, `${situation}: Auf der Karte steht ${JSON.stringify(texts)}, erwartet ist ${JSON.stringify(shows)} ohne ${JSON.stringify(hides)}`);
}
