import assert from "node:assert/strict";
import { NAME, buyButton, field, shownOrder, wordsAtField } from "./bezahlseite.js";
import { LOOK_FUNCTIONS } from "./lesbarkeit.js";
import { isShown, shownText } from "./neue-seite-im-browser.js";
import { inPage, isCovered, isInWindow } from "./startseite-im-browser.js";

export const LANGUAGES = Object.freeze({ de: "de-DE", en: "en-US" });
export const nameOfSize = ({ width, height }) => `${width} × ${height}`;
const HERMES = /^Hermes$/i;
const BANK = /^(?:Bank von Phrygien|Bank of Phrygia)$/i;
export const CALL = Object.freeze({
  "1": { speaker: HERMES, piece: "hoerer", de: /Midas.*neue Karte/i, en: /Midas.*new card/i },
  "2": { speaker: BANK, piece: "karte", de: /vierte/i, en: /fourth/i },
  "3": { speaker: HERMES, piece: "karte", de: /massiv/i, en: /solid/i },
  "4": { speaker: BANK, piece: "feder", de: /unterschreiben/i, en: /sign in person/i },
  "5": { speaker: HERMES, piece: "feder", de: /Feder/i, en: /quill/i },
  "6": { speaker: BANK, piece: "hoerer", de: /schicken die Karte/i, en: /send the card/i },
});
export const SIGN = "Schild";
const LONG_ENOUGH_TO_READ_MS = 2000;
const MOST_TAB_STOPS = 40;

function textHolders() {
  const holdsText = (element) => [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim());
  return [...document.querySelectorAll("main *")].filter((element) => element instanceof HTMLElement && holdsText(element) && isShown(element));
}

function shownSentences() {
  const holders = textHolders();
  return Object.entries(window.callUnderTest).flatMap(([number, wordings]) =>
    holders.filter((element) => wordings.some((wording) => wording.test(shownText(element)))).map((element) => ({ number, element })),
  );
}

function atColumn() {
  const parts = shownSentences().map(({ number }) => number);
  if (textHolders().some((element) => /vergoldet|gilded/i.test(shownText(element)))) parts.push("Schild");
  return parts.join(" und ") || "nichts";
}

function pieceOnColumn() {
  const pieces = [...document.querySelectorAll("main [data-stueck]")].filter(isShown);
  return pieces.map((piece) => piece.dataset.stueck).join();
}

function bubbleOf(sentence) {
  let bubble = sentence;
  while (shownText(bubble) === shownText(sentence) && bubble.localName !== "main") bubble = bubble.parentElement;
  return bubble;
}

function orderCard() {
  let card = document.querySelector("main h1");
  while (!card.innerText.includes("€")) card = card.parentElement;
  if (card.localName === "main" || card.querySelector("form")) throw new Error("Die Bestellkarte ist kein eigener Kasten, der Test misst nichts");
  return card;
}

function sentencePlaces() {
  const card = orderCard().getBoundingClientRect();
  return shownSentences().map(({ number, element }) => {
    const bubble = bubbleOf(element);
    const boxes = [bubble, ...bubble.querySelectorAll("*")].filter(isShown).map((part) => part.getBoundingClientRect());
    return {
      number,
      speaker: shownText(bubble).replace(shownText(element), "").trim(),
      top: Math.min(...boxes.map((box) => box.top)),
      cardBottom: card.bottom,
      inWindow: [bubble, element].every(isInWindow),
      covered: isCovered(element, element.getBoundingClientRect()),
    };
  });
}

function announcers() {
  return shownSentences().flatMap(({ element }) => {
    const announcer = element.closest('[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"], output');
    return announcer ? [announcer.cloneNode().outerHTML] : [];
  });
}

function hintsInForm() {
  const hints = [...document.querySelectorAll("main form .hinweis")].filter((hint) => isShown(hint) && shownText(hint));
  const isHidden = (hint) => !isInWindow(hint) || isCovered(hint, hint.getBoundingClientRect());
  return { shown: hints.map(shownText), hidden: hints.filter(isHidden).map(shownText) };
}

function record() {
  window.shownSoFar = [];
  const look = () => {
    const shows = atColumn();
    if (window.shownSoFar.at(-1)?.shows !== shows) window.shownSoFar.push({ shows, since: performance.now() });
    requestAnimationFrame(look);
  };
  look();
}

const PATTERNS = `{ ${Object.entries(CALL).map(([number, { de, en }]) => `"${number}": [${de}, ${en}]`).join()} }`;
const FUNCTIONS = [textHolders, shownSentences, atColumn, pieceOnColumn, bubbleOf, orderCard, sentencePlaces, announcers, isInWindow, hintsInForm, record, ...LOOK_FUNCTIONS];
export const inCall = (call) => inPage(`(window.callUnderTest = ${PATTERNS}, ${call})`, { scope: "main", functions: FUNCTIONS });
export const shownNow = (tab) => tab.evaluate(inCall("atColumn()"));

export async function untilShows(tab, wanted) {
  await tab.until(`Zu sehen ist genau: ${wanted}`, inCall(`atColumn() === ${JSON.stringify(wanted)}`)).catch(async (error) => {
    throw new Error(`${error.message}. Zu sehen ist: ${await shownNow(tab)}`);
  });
}

export async function shownInOrder(tab) {
  await tab.settle();
  const shown = await tab.evaluate("window.shownSoFar");
  return { order: shown.map(({ shows }) => shows), since: (number) => shown.find(({ shows }) => shows === number).since };
}

export const FIELDS = Object.freeze({
  name: field("name"),
  email: field("email"),
  payment: `document.querySelector("main form iframe")`,
  consent: field("consent"),
  buy: `(${buyButton("de")} ?? ${buyButton("en")})`,
});
export const focusOn = (tab, which) => tab.evaluate(`${FIELDS[which]}.focus()`);
export const clickInto = (tab, which) => tab.clickOn(which, FIELDS[which]);
export const leaveForm = (tab) => tab.clickOn("Überschrift der Bestellkarte", `document.querySelector("main h1")`);

export async function tabTo(tab, which) {
  const isThere = `document.activeElement === ${FIELDS[which]}`;
  for (let stops = 0; stops < MOST_TAB_STOPS && !(await tab.evaluate(isThere)); stops += 1) await tab.press("Tab");
  assert.equal(await tab.evaluate(isThere), true, `Mit der Tabulatortaste nicht erreichbar: ${which}`);
}

export const REFUSED_FIELDS = Object.freeze([
  { which: "name", what: "im leeren Namensfeld", given: {} },
  { which: "email", what: "im E-Mail-Feld mit „abc“", given: { name: NAME, email: "abc" } },
]);

export async function enterIsRefused(tab, { which, given }, untilThere) {
  for (const [other, value] of Object.entries(given)) await tab.evaluate(`${FIELDS[other]}.value = ${JSON.stringify(value)}`);
  await clickInto(tab, which);
  await untilThere();
  await tab.settle();
  const before = await tab.evaluate(wordsAtField(which));
  await tab.press("Enter");
  await tab.until(`Enter schickt das Formular ab, und am Feld steht ein Hinweis: ${which}`, `${wordsAtField(which)} !== ${JSON.stringify(before)}`);
  assert.equal(await tab.evaluate(`document.activeElement === ${FIELDS[which]}`), true, `Der Cursor steht nicht mehr im Feld: ${which}`);
}

export const orderingOn = (visit) => (given, check) =>
  visit(given, async (page) => {
    await shownOrder(page.tab);
    await untilShows(page.tab, SIGN);
    await page.tab.evaluate(inCall("record()"));
    await check(page);
  });

export async function throughTheCall(tab, use, atSentence = async () => {}) {
  for (const [which, sentences] of Object.entries({ name: ["1"], email: ["1"], payment: ["2", "3"], consent: ["4", "5"], buy: ["6"] })) {
    await use(tab, which);
    for (const number of sentences) {
      await untilShows(tab, number);
      await tab.settle();
      await atSentence(number);
    }
  }
}

export async function assertWholeCall(tab) {
  const { order, since } = await shownInOrder(tab);
  assert.deepEqual(order, [SIGN, "1", "2", "3", "4", "5", "6"], "Die Sätze kommen nicht der Reihe nach, oder das Schild steht zwischendurch da");
  for (const [first, next] of [["2", "3"], ["4", "5"]]) {
    const stands = since(next) - since(first);
    assert.ok(stands >= LONG_ENOUGH_TO_READ_MS, `Satz ${first} steht nur ${Math.round(stands)} ms, zu kurz zum Lesen`);
  }
}
