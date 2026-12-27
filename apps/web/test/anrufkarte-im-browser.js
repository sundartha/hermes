import assert from "node:assert/strict";
import { isShown } from "./neue-seite-im-browser.js";
import { inPage } from "./startseite-im-browser.js";

const NO_CARD = "In der sichtbaren Geschichte steht keine Anrufkarte aus src/ui/widgets/call";

export const DESKTOP = Object.freeze({ width: 1440, height: 900 });
export const PHONE = Object.freeze({ width: 390, height: 844 });
export const TAVERN = 2;
export const SENATE = 3;
const LAST_SCENE = 5;

export const STORY_CLOCK = `(() => {
  const FRAME_MS = 33;
  const STORY_FRAMES_PER_FRAME = 4;
  const nextFrame = requestAnimationFrame.bind(window);
  const waiting = new Map();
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
  const drawStory = () => {
    if (!window.storyHolds) time += FRAME_MS;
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

export const goToScene = (tab, scene) => askCard(tab, `scrollStoryTo(${scene / LAST_SCENE})`);

export const letStoryRun = (tab) => tab.evaluate("window.storyHoldsWhen = () => false; window.storyHolds = false;");

export async function assertCardShows(tab, { shows, hides = [] }, situation) {
  const asExpected = `((texts) => texts && ${JSON.stringify(shows)}.every((text) => texts.includes(text)) && !${JSON.stringify(hides)}.some((text) => texts.includes(text)))(textsOnCard())`;
  await tab.evaluate(`window.storyHolds = false; window.storyHoldsWhen = () => ${inPage(asExpected, { functions: [shownCard, textsOnCard] })};`);
  await tab.until(situation, "window.storyHolds").catch(() => null);
  const texts = await readCard(tab);
  assert.ok(texts, `${situation}: ${NO_CARD}`);
  const difference = { "fehlt": shows.filter((text) => !texts.includes(text)), "zu viel": hides.filter((text) => texts.includes(text)) };
  assert.deepEqual(difference, { "fehlt": [], "zu viel": [] }, `${situation}: Auf der Karte steht ${JSON.stringify(texts)}, erwartet ist ${JSON.stringify(shows)} ohne ${JSON.stringify(hides)}`);
}
