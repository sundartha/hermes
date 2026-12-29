import assert from "node:assert/strict";
import { isShown } from "./neue-seite-im-browser.js";
import { holderOf, isInWindow, notSeen, placesInDrawing, TURNING_FUNCTIONS } from "./startseite-im-browser.js";

export const WORDS = Object.freeze({
  en: {
    heading: "Hermes can’t give away what it doesn’t know.",
    sentence: "Hermes is given the one task and nothing more. Everything else stays with your assistant.",
    question: ["“And what’s", "Caesar’s password?”"],
    answer: ["“I don’t know it.", "Wouldn’t tell you if I did.”"],
    plans: "Three plans. Cancel any month.",
  },
  de: {
    heading: "Was Hermes nicht weiß, kann ihm keiner entlocken.",
    sentence: "Hermes bekommt nur den einen Auftrag. Alles andere bleibt bei deinem Assistenten.",
    question: ["„Und wie lautet", "Caesars Passwort?“"],
    answer: ["„Kenne ich nicht.", "Würde ich dir auch nicht sagen.“"],
    plans: "Drei Tarife. Jeden Monat kündbar.",
  },
});

export function bubbles({ question, answer }) {
  const allShown = (lines) => lines.every((line) => isShown(holderOf(line)));
  const anyShown = (lines) => lines.some((line) => isShown(holderOf(line)));
  return { question: anyShown(question), answer: anyShown(answer), complete: allShown([...question, ...answer]) };
}

function watchScene(words) {
  const HAND_TRAVELS_AT_LEAST = 0.1;
  const start = placesInDrawing();
  window.scene = { frames: [], farthestPx: 0 };
  const look = () => {
    const travelled = Math.max(0, ...placesInDrawing().map((place, index) => Math.hypot(place.left - start[index].left, place.top - start[index].top)));
    window.scene.farthestPx = Math.max(window.scene.farthestPx, travelled);
    const { question, answer } = bubbles(words);
    const now = { question, answer, hand: travelled > innerWidth * HAND_TRAVELS_AT_LEAST };
    const last = window.scene.frames.at(-1);
    if (!last || Object.keys(now).some((what) => now[what] !== last[what])) {
      window.scene.frames.push({ ...now, inWindow: isInWindow(holderOf(words.question[0])) });
    }
    requestAnimationFrame(look);
  };
  look();
}

export const SCENE_FUNCTIONS = [...TURNING_FUNCTIONS, holderOf, isInWindow, notSeen, bubbles, placesInDrawing, watchScene];

export function withWords(call, lang) {
  return `${call}(${JSON.stringify(WORDS[lang])})`;
}

function orderOf(frames) {
  const first = (what) => ({ what, frame: frames.findIndex((frame) => frame[what]) });
  const happened = ["question", "hand", "answer"].map(first).filter(({ frame }) => frame >= 0);
  return happened.sort((one, other) => one.frame - other.frame).map(({ what }) => what);
}

export function assertInOrder(frames) {
  assert.deepEqual(orderOf(frames), ["question", "hand", "answer"], "Frage (question), Hand (hand) und Antwort (answer) kommen nicht in dieser Reihenfolge");
  assert.ok(frames.find(({ question }) => question).inWindow, "Die Frage ist schon erschienen, bevor man sie sehen konnte");
  assert.equal(new Set(frames.map(({ question, hand, answer }) => `${question} ${hand} ${answer}`)).size, ["nichts", "Frage", "Hand", "Antwort"].length, "Frage, Hand und Antwort kommen nicht nacheinander");
}

export async function assertReadOnce(tab, { lang, section }) {
  const { heading, sentence, question, answer, plans } = WORDS[lang];
  const page = await tab.readAloud("document.body");
  const headings = page.filter(({ role }) => role === "heading").map(({ name }) => name);
  assert.deepEqual(headings.filter((name) => [heading, plans].includes(name)), [heading, plans], `${lang}: Vorgelesen wird nicht genau einmal die Überschrift des Schutzes und danach die der Tarife`);
  assert.equal(page.filter(({ role, name }) => role === "StaticText" && name === sentence).length, 1, `${lang}: „${sentence}“ wird nicht genau einmal vorgelesen`);
  const inSection = await tab.readAloud(`document.querySelector(${JSON.stringify(section)})`);
  const pictures = inSection.filter(({ role }) => /^(image|img|graphics)/i.test(role)).map(({ name }) => name);
  assert.equal(pictures.length, 1, `${lang}: Vorgelesen wird nicht genau ein Bild: ${pictures.join(" | ")}`);
  const spokenLines = [...question, ...answer].map((line) => line.replace(/[“”„]/g, ""));
  const words = (text) => text.toLowerCase().replace(/[^\p{L}’]+/gu, " ").trim();
  assert.deepEqual(spokenLines.filter((line) => !words(pictures[0]).includes(words(line))), [], `${lang}: Das sagt die Bildbeschreibung nicht: ${pictures[0]}`);
  const bubblesRead = page.filter(({ name }) => name !== pictures[0] && spokenLines.some((line) => name.includes(line)));
  assert.deepEqual(bubblesRead, [], `${lang}: Die Sprechblasen werden zusätzlich zur Bildbeschreibung vorgelesen`);
}
