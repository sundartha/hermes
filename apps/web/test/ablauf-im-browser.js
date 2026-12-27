import assert from "node:assert/strict";
import { inScope } from "./startseite-im-browser.js";

export const WORDS = Object.freeze({
  en: {
    heading: "How your assistant picks up the phone.",
    task: ["Table for four,", "Friday, 8 pm."],
    promise: ["“Friday at eight?", "Noted.”"],
    summary: ["Booked: Friday, 8 pm,", "table for four.", "The tavern can’t wait."],
    captions: ["You say", "what you need.", "hands over the task.", "Hermes makes the call.", "The tavern picks up."],
    choice: { asked: "Pick a task:", tasks: ["Book a table", "Find the cloak", "Park the chariot"] },
    chatHead: "Your assistant",
    sign: "Tavern",
    described: ["Table for four, Friday, 8 pm", "Hermes", "tavern", "answer"],
    next: "Hermes can’t give away what it doesn’t know.",
  },
  de: {
    heading: "Wie dein Assistent zum Hörer greift.",
    task: ["Tisch für vier,", "Freitag, 20 Uhr."],
    promise: ["„Freitag um acht?", "Ist notiert.“"],
    summary: ["Reserviert: Freitag, 20 Uhr,", "Tisch für vier.", "Die Taverne freut sich."],
    captions: ["Du sagst,", "was ansteht.", "gibt den Auftrag.", "Hermes ruft an.", "Die Taverne hebt ab."],
    choice: { asked: "Such dir einen Auftrag aus:", tasks: ["Tisch buchen", "Mantel suchen", "Wagen parken"] },
    chatHead: "Dein Assistent",
    sign: "Taverne",
    described: ["Tisch für vier, Freitag, 20 Uhr", "Hermes", "Taverne", "Antwort"],
    next: "Was Hermes nicht weiß, kann ihm keiner entlocken.",
  },
});

export function everyLine() {
  const holdsText = (element) => [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim());
  const lines = inScope("*").filter(holdsText).map((element) => element.closest("text, h2, p, a, button") ?? element);
  return [...new Set(lines)].map((line) => line.textContent.replace(/\s+/g, " ").trim());
}

export async function assertOnlyTheThreeSteps(tab, ask, { lang, captions }) {
  const { heading, choice, task, promise, summary, chatHead, sign } = WORDS[lang];
  const expected = [heading, choice.asked, ...choice.tasks, chatHead, task.join(" "), ...promise, ...summary, sign, ...captions];
  assert.deepEqual((await ask(tab, "everyLine()")).sort(), expected.sort(), `${lang}: Im Abschnitt stehen nicht genau Überschrift, Auswahl, Auftrag, Zusage, Antwort und die drei Schritte`);
  assert.deepEqual((await ask(tab, "controls()")).map(({ name }) => name), choice.tasks, `${lang}: Anklicken lassen sich nicht genau die drei Aufträge`);
}

export function undrawnWords(element) {
  const drawnWidth = (node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect().width;
  };
  const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const missing = [];
  while (nodes.nextNode()) if (nodes.currentNode.data.trim() && !drawnWidth(nodes.currentNode)) missing.push(nodes.currentNode.data);
  return missing;
}
