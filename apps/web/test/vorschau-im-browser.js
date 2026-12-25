import assert from "node:assert/strict";
import { clickByText, shownText } from "./neue-seite-im-browser.js";
import { assistantInHeadline, assistantOnPhone, CALLER_FUNCTIONS, FULLY_SHOWN, opacityOf, PHONE_UNDER_TEST, phoneOnStart } from "./startbildschirm-im-browser.js";
import { focusLook, HALF, inPage, inScope, nameOf } from "./startseite-im-browser.js";

const HOME = "/neu/";
const HTTP_OK = 200;
const CLOCK_TOLERANCE_S = 2;
const MS_PER_SECOND = 1000;
export const CLOSE_PX = 15;
const SENTENCE_DEADLINE_MS = 10_000;

export const WORDS = Object.freeze({
  en: {
    answer: "Answer call",
    hangUp: "Hang up",
    state: "Preview without sound",
    ended: "Call ended",
    slide: "Slide to answer",
    sentences: [
      "Hello, this is Hermes.",
      "I make phone calls for your assistant.",
      "I book tables and check in with the doctor’s office.",
      "I pick up when someone calls back.",
      "Afterwards, your chat shows what came of it.",
    ],
  },
  de: {
    answer: "Anruf annehmen",
    hangUp: "Auflegen",
    state: "Vorschau ohne Ton",
    ended: "Anruf beendet",
    slide: "Zum Annehmen streichen",
    sentences: [
      "Guten Tag, hier ist Hermes.",
      "Ich telefoniere für deinen Assistenten.",
      "Ich reserviere Tische und frage beim Arzt nach.",
      "Ich gehe ran, wenn jemand zurückruft.",
      "Danach steht in deinem Chat, was dabei herauskam.",
    ],
  },
});
export const ALL_SENTENCES = WORDS.en.sentences.map((_sentence, index) => index);

export const RECORD_MICROPHONE = `window.microphoneAsked = [];
MediaDevices.prototype.getUserMedia = async () => { window.microphoneAsked.push("getUserMedia"); throw new DOMException("denied", "NotAllowedError"); };
Navigator.prototype.webkitGetUserMedia = (_wanted, _granted, refused) => { window.microphoneAsked.push("webkitGetUserMedia"); refused(new DOMException("denied", "NotAllowedError")); };`;

function markPhone() {
  phoneOnStart()?.setAttribute("data-telefon-im-test", "");
}

export function phoneButton(label) {
  const phone = phoneOnStart();
  return inScope("button").find((button) => phone?.contains(button) && nameOf(button) === label);
}

function textOnPhone() {
  return shownText(phoneOnStart()).toLowerCase();
}

export function saysOnPhone(wording) {
  return textOnPhone().includes(wording.toLowerCase());
}

export function isRinging(lang) {
  const button = phoneButton(WORDS[lang].answer);
  if (!button || !document.querySelector(window.scopeUnderTest).closest("[data-geladen]")) return false;
  const fading = phoneOnStart().getAnimations({ subtree: true }).some((motion) => motion instanceof CSSTransition && motion.playState === "running");
  return !fading && opacityOf(button) >= FULLY_SHOWN && !phoneButton(WORDS[lang].hangUp);
}

export function isPreviewShown(lang) {
  return saysOnPhone(WORDS[lang].state) && Boolean(phoneButton(WORDS[lang].hangUp));
}

export function textPartsOfPhone() {
  const phone = phoneOnStart();
  return inScope(":not(svg, svg *)").filter((element) => phone.contains(element));
}

function sentencesShown(lang) {
  const parts = textPartsOfPhone();
  return WORDS[lang].sentences.flatMap((sentence, index) => {
    const holder = parts.findLast((element) => shownText(element).includes(sentence));
    return holder && [holder, ...holder.querySelectorAll("*")].every((part) => opacityOf(part) >= FULLY_SHOWN) ? [index] : [];
  });
}

function clockSeconds() {
  const clock = textPartsOfPhone().find((element) => /^\d+:\d\d$/.test(shownText(element)) && shownText(element) !== "9:41");
  if (!clock) return null;
  const [minutes, seconds] = shownText(clock).split(":").map(Number);
  const secondsPerMinute = 60;
  return minutes * secondsPerMinute + seconds;
}

function watchPreview(lang) {
  const seen = { sentences: [], clock: [] };
  window.previewSeen = seen;
  let before = [];
  const look = () => {
    if (window.previewSeen !== seen) return;
    const now = sentencesShown(lang);
    seen.sentences.push(...now.filter((index) => !before.includes(index)));
    before = now;
    const seconds = clockSeconds();
    if (seconds !== null && seconds !== seen.clock.at(-1)?.seconds) seen.clock.push({ seconds, at: performance.now() });
    requestAnimationFrame(look);
  };
  look();
}

function callerIsSteady() {
  const changing = inScope("h1")[0].getAnimations({ subtree: true }).some((motion) => motion.playState === "running");
  return !changing && assistantInHeadline() !== null && assistantInHeadline() === assistantOnPhone();
}

function placeOfKnob() {
  const phone = phoneOnStart().getBoundingClientRect();
  const knob = phoneButton(WORDS.en.answer).getBoundingClientRect();
  return { left: knob.left + knob.width / HALF, top: knob.top + knob.height / HALF, phoneWidth: phone.width };
}

async function knobAtRest() {
  const stillFrames = 6;
  const shakingPx = 4;
  let start = placeOfKnob();
  for (let still = 0; still < stillFrames; still += 1) {
    await new Promise(requestAnimationFrame);
    const now = placeOfKnob();
    if (Math.abs(now.left - start.left) <= shakingPx) continue;
    start = now;
    still = 0;
  }
  return placeOfKnob();
}

function looksOfFocusedButton() {
  const button = document.activeElement;
  const look = () => [button, ...button.querySelectorAll("*")].map(focusLook).join(" | ");
  const focused = look();
  button.blur();
  const resting = look();
  button.focus();
  return { focused, resting };
}

function centerOfButton(label) {
  const box = phoneButton(label).getBoundingClientRect();
  return { left: box.left + box.width / HALF, top: box.top + box.height / HALF };
}

function clickLikeTalkBackInChrome() {
  const button = document.activeElement;
  const { left, top } = centerOfButton(nameOf(button));
  const shared = { bubbles: true, cancelable: true, composed: true, view: window, clientX: left, clientY: top, detail: 1, buttons: 1 };
  const pointer = { ...shared, pointerId: 1, pointerType: "mouse", isPrimary: true };
  button.dispatchEvent(new PointerEvent("pointerdown", pointer));
  button.dispatchEvent(new MouseEvent("mousedown", shared));
  button.dispatchEvent(new PointerEvent("pointerup", pointer));
  button.dispatchEvent(new MouseEvent("mouseup", shared));
  button.dispatchEvent(new PointerEvent("click", pointer));
}

async function switchLanguageDuring(index, { from, to }) {
  const giveUpAt = performance.now() + SENTENCE_DEADLINE_MS;
  while (!sentencesShown(from).includes(index)) {
    if (performance.now() > giveUpAt) return null;
    await new Promise(requestAnimationFrame);
  }
  [...document.querySelectorAll("footer button")].find((button) => shownText(button).toLowerCase() === to).click();
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return textOnPhone();
}

export const PREVIEW_FUNCTIONS = [
  `const WORDS = ${JSON.stringify(WORDS)}; const SENTENCE_DEADLINE_MS = ${SENTENCE_DEADLINE_MS};`, ...CALLER_FUNCTIONS, markPhone, phoneButton, textOnPhone, saysOnPhone, isRinging, isPreviewShown, textPartsOfPhone, sentencesShown,
  clockSeconds, watchPreview, callerIsSteady, placeOfKnob, knobAtRest, looksOfFocusedButton, centerOfButton, clickLikeTalkBackInChrome, switchLanguageDuring,
];

export const MOUSE = Object.freeze({
  hover: async (tab, spot) => {
    await tab.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", "x": spot.left, "y": spot.top });
    await tab.settle();
  },
  press: (tab, spot) => tab.cdp("Input.dispatchMouseEvent", { type: "mousePressed", "x": spot.left, "y": spot.top, button: "left", clickCount: 1 }),
  move: (tab, spot) => tab.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", "x": spot.left, "y": spot.top, button: "left", buttons: 1 }),
  release: (tab, spot) => tab.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", "x": spot.left, "y": spot.top, button: "left", clickCount: 1 }),
});
const touch = (type) => (tab, spot) => tab.cdp("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ "x": spot.left, "y": spot.top }] });
export const FINGER = Object.freeze({ hover: async () => {}, press: touch("touchStart"), move: touch("touchMove"), release: touch("touchEnd") });

export function assertClockRan(clock) {
  const [first] = clock;
  const last = clock.at(-1);
  const seconds = clock.map((entry) => entry.seconds);
  assert.equal(first?.seconds, 0, `Die Gesprächszeit beginnt nicht bei 0:00, gesehen (Sekunden): ${seconds.join(", ") || "keine"}`);
  assert.deepEqual(seconds, [...new Set(seconds)].sort((one, other) => one - other), "Die Gesprächszeit läuft nicht vorwärts");
  const passed = (last.at - first.at) / MS_PER_SECOND;
  assert.ok(Math.abs(last.seconds - passed) <= CLOCK_TOLERANCE_S, `Die Uhr zeigt ${last.seconds} s, vergangen sind ${passed.toFixed(1)} s`);
}

export function buttonNames(nodes) {
  return nodes.filter((node) => node.role === "button").map((node) => node.name);
}

export function previewTools(scope, { phoneInWindow = "center" } = {}) {
  function onStart(call) {
    return inPage(call, { scope, functions: PREVIEW_FUNCTIONS });
  }

  function ask(tab, call) {
    return tab.evaluate(onStart(call));
  }

  async function waitUntilRinging(tab, lang = "en") {
    await tab.until(`Das Telefon klingelt und hat einen Knopf „${WORDS[lang].answer}“`, onStart(`isRinging("${lang}")`));
  }

  async function waitForPreview(tab, lang = "en") {
    await tab.until(`Am Telefon stehen „${WORDS[lang].state}“ und der Knopf „${WORDS[lang].hangUp}“`, onStart(`isPreviewShown("${lang}")`));
  }

  async function waitForSentence(tab, index, lang = "en") {
    await tab.until(`Am Telefon steht „${WORDS[lang].sentences[index]}“`, onStart(`sentencesShown("${lang}").includes(${index})`));
  }

  async function openRingingPhone(tab) {
    assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
    assert.ok(await tab.evaluate(clickByText('[role="dialog"] button', "Necessary only")), "Die Cookie-Karte hat keinen Knopf „Necessary only“");
    await ask(tab, "markPhone()");
    const phone = `document.querySelector(${JSON.stringify(PHONE_UNDER_TEST)})`;
    assert.ok(await tab.evaluate(`Boolean(${phone})`), "Auf dem Startbildschirm steht kein Telefon");
    await tab.evaluate(`${phone}.scrollIntoView({ block: "${phoneInWindow}", behavior: "instant" })`);
    await waitUntilRinging(tab);
  }

  async function pullKnob(tab, pointer, share) {
    await pointer.hover(tab, await ask(tab, "knobAtRest()"));
    const start = await ask(tab, "knobAtRest()");
    const end = { left: start.left + start.phoneWidth * share, top: start.top };
    await pointer.press(tab, start);
    const steps = 8;
    for (let step = 1; step <= steps; step += 1) {
      await pointer.move(tab, { left: start.left + ((end.left - start.left) * step) / steps, top: start.top });
    }
    return { start, end, release: () => pointer.release(tab, end) };
  }

  async function waitForFocus(tab, label) {
    await tab.until(`Der Fokus liegt auf „${label}“`, onStart(`nameOf(document.activeElement) === ${JSON.stringify(label)}`));
  }

  return { onStart, ask, waitUntilRinging, waitForPreview, waitForSentence, openRingingPhone, pullKnob, waitForFocus };
}
