import assert from "node:assert/strict";
import { shownText } from "./neue-seite-im-browser.js";

export const CONTACT = "kontakt@sundartha.com";
const GMAIL = "https://mail.google.com/mail/?view=cm&fs=1&to=kontakt@sundartha.com";
const OUTLOOK = "https://outlook.live.com/mail/0/deeplink/compose?to=kontakt@sundartha.com";
const MAIL_APP = "mailto:kontakt@sundartha.com";
const NEXT_TO_THE_CARD = 20;
const VEIL = Object.freeze({ red: 28, green: 10, blue: 15, opacity: 0.66 });
const LARGEST_COLOR_STEP = 3;

export const GERMAN_CARD = {
  heading: "Schreib uns. Wir lesen es.",
  ways: [["Gmail", GMAIL], ["Outlook", OUTLOOK], ["Mail-App", MAIL_APP]],
  address: CONTACT,
  copy: "Adresse kopieren",
  allInWindow: true,
};
export const ENGLISH_CARD = {
  heading: "Write to us. We’ll read it.",
  ways: [["Gmail", GMAIL], ["Outlook", OUTLOOK], ["Mail app", MAIL_APP]],
  address: CONTACT,
  copy: "Copy address",
  allInWindow: true,
};

const HEADINGS = JSON.stringify([GERMAN_CARD.heading, ENGLISH_CARD.heading]);
const OPEN_CARD = `[...document.querySelectorAll("dialog[open]")].find((dialog) => ${HEADINGS}.includes((${shownText})(dialog.querySelector("h2"))))`;

export const CARD = `(() => {
  const shownText = ${shownText};
  const card = ${OPEN_CARD};
  if (!card) return null;
  const inWindow = (element) => {
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight;
  };
  return {
    heading: shownText(card.querySelector("h2")),
    ways: [...card.querySelectorAll("a")].map((link) => [shownText(link), link.href]),
    address: shownText(card.querySelector("b")),
    copy: shownText(card.querySelector("b + button")),
    allInWindow: [...card.querySelectorAll("h2, a, b, button")].every(inWindow),
  };
})()`;
export const CARD_OPEN = `${CARD} !== null`;
export const COPY = `${OPEN_CARD}.querySelector("b + button")`;
export const CROSS = `${OPEN_CARD}.querySelector('[aria-label="Schließen"]')`;
export const FOCUSED_LINK = `document.activeElement.closest("a")?.innerText ?? "kein Verweis"`;

export const WAYS_TO_CLOSE_CARD = Object.entries({
  Escape: (tab) => tab.press("Escape"),
  Kreuz: (tab) => tab.clickOn("Schließen", CROSS),
  daneben: (tab) => tab.clickAt(NEXT_TO_THE_CARD, NEXT_TO_THE_CARD),
});

export async function openCardWith(tab, name, link) {
  await tab.clickOn(name, link);
  await tab.until("Die Karte „Schreib uns“ ist offen", CARD_OPEN);
}

export function assertDimmedOnce(open, closed, where) {
  const veil = [VEIL.red, VEIL.green, VEIL.blue];
  const expected = closed.map((value, channel) => Math.round(value * (1 - VEIL.opacity) + veil[channel] * VEIL.opacity));
  const step = Math.max(...open.map((value, channel) => Math.abs(value - expected[channel])));
  assert.ok(step <= LARGEST_COLOR_STEP, `${where}: Bei offener Karte ist die Farbe ${open}, einmal abgedunkelt wäre sie ${expected}, ohne Karte ist sie ${closed}`);
}
