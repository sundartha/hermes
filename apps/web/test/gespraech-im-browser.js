import assert from "node:assert/strict";
import { clickByText, shownText } from "./neue-seite-im-browser.js";
import { assistantInHeadline, assistantOnPhone, CALLER_FUNCTIONS, FULLY_SHOWN, opacityOf, PHONE_UNDER_TEST, phoneOnStart } from "./startbildschirm-im-browser.js";
import { focusLook, HALF, inPage, inScope, isClipped, isCovered, isInWindow, nameOf } from "./startseite-im-browser.js";

const HOME = "/neu/";
const HTTP_OK = 200;
const CLOCK_TOLERANCE_S = 2;
const MS_PER_SECOND = 1000;
export const CLOSE_PX = 15;
const MIN_FONT_PX = 9;

export const WORDS = Object.freeze({
  en: {
    answer: "Answer call",
    hangUp: "Hang up",
    mute: "Mute",
    muted: "You’re muted",
    slide: "Slide to answer",
    caller: "AI assistant via Hermes",
    connecting: "connecting …",
    listening: "Hermes is listening",
    speaking: "Hermes is speaking",
    ended: "Call ended",
    noCall: "No call",
    unreachable: "Hermes cannot be reached right now. Please try again in a moment.",
    dropped: "The connection dropped. Just pick up again.",
    notAllowed: "The microphone is not allowed. Allow it in your browser and pick up again.",
    noMicrophone: "No microphone found. Hermes needs one to talk to you.",
    microphoneFails: "The microphone cannot be opened right now.",
    unsupported: "This browser cannot use the microphone here.",
    offline: "No network connection. Please try again in a moment.",
    enough: "That is enough chatting for today. Connect your assistant, and I will make calls for you.",
    quoted: (sentence) => `“${sentence}”`,
  },
  de: {
    answer: "Anruf annehmen",
    hangUp: "Auflegen",
    mute: "Stumm",
    muted: "Du bist stumm",
    slide: "Zum Annehmen streichen",
    caller: "KI-Assistent über Hermes",
    connecting: "verbindet …",
    listening: "Hermes hört zu",
    speaking: "Hermes spricht",
    ended: "Anruf beendet",
    noCall: "Kein Gespräch",
    unreachable: "Hermes ist gerade nicht erreichbar. Versuch es gleich noch einmal.",
    dropped: "Die Verbindung ist abgerissen. Nimm einfach noch einmal an.",
    notAllowed: "Das Mikrofon ist nicht freigegeben. Erlaube es im Browser und nimm noch einmal an.",
    noMicrophone: "Kein Mikrofon gefunden. Zum Sprechen braucht Hermes eines.",
    microphoneFails: "Das Mikrofon lässt sich gerade nicht öffnen.",
    unsupported: "In diesem Browser lässt sich das Mikrofon hier nicht nutzen.",
    offline: "Keine Verbindung zum Netz. Versuch es gleich noch einmal.",
    enough: "Für heute haben wir genug geplaudert. Verbinde deinen Assistenten, dann telefoniere ich für dich.",
    quoted: (sentence) => `„${sentence}“`,
  },
});
export const SENTENCE = Object.freeze({ en: "Hello, this is Hermes. How can I help you?", de: "Guten Tag, hier ist Hermes. Was kann ich für dich tun?" });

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

export function isInCall(lang) {
  return ["connecting", "listening", "speaking"].some((state) => isShownInCall(state, lang));
}

export function isShownInCall(state, lang) {
  return saysOnPhone(WORDS[lang][state]) && Boolean(phoneButton(WORDS[lang].hangUp));
}

export function textPartsOfPhone() {
  const phone = phoneOnStart();
  return inScope(":not(svg, svg *)").filter((element) => phone.contains(element));
}

function clockSeconds() {
  const clock = textPartsOfPhone().find((element) => /^\d+:\d\d$/.test(shownText(element)) && shownText(element) !== "9:41");
  if (!clock) return null;
  const [minutes, seconds] = shownText(clock).split(":").map(Number);
  const secondsPerMinute = 60;
  return minutes * secondsPerMinute + seconds;
}

function watchClock() {
  const seen = [];
  window.clockSeen = seen;
  const look = () => {
    if (window.clockSeen !== seen) return;
    const seconds = clockSeconds();
    if (seconds !== null && seconds !== seen.at(-1)?.seconds) seen.push({ seconds, at: performance.now() });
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

function drawnScale(element) {
  let matrix = new DOMMatrix();
  for (let part = element; part; part = part.parentElement) {
    const { transform, scale } = getComputedStyle(part);
    if (scale !== "none") matrix = new DOMMatrix().scale(parseFloat(scale)).multiply(matrix);
    if (transform !== "none") matrix = new DOMMatrix(transform).multiply(matrix);
  }
  return Math.hypot(matrix.a, matrix.b) * (element.currentCSSZoom ?? 1);
}

export function problemsOf(element, { text = true } = {}) {
  if (!element) return ["fehlt"];
  const range = document.createRange();
  range.selectNodeContents(element);
  const boxes = text ? [...range.getClientRects()].filter((box) => box.width > 0) : [element.getBoundingClientRect()];
  const fontPx = parseFloat(getComputedStyle(element).fontSize) * drawnScale(element);
  return [
    !isInWindow(element) && "nicht ganz im Fenster",
    boxes.some((box) => isClipped(element, box)) && "abgeschnitten",
    boxes.some((box) => isCovered(element, box)) && "verdeckt",
    text && fontPx < MIN_FONT_PX && `nur ${fontPx.toFixed(1)} px groß`,
  ].filter(Boolean);
}

export function partSaying(wording) {
  const onlyForScreenReaders = (element) => element.getBoundingClientRect().height <= 1;
  return textPartsOfPhone().findLast((element) => shownText(element).toLowerCase() === wording.toLowerCase() && !onlyForScreenReaders(element));
}

function problemsOfCaller(lang) {
  const line = partSaying(WORDS[lang].caller);
  const problems = problemsOf(line).filter((problem) => problem !== "verdeckt");
  if (!line) return problems;
  const box = line.getBoundingClientRect();
  const [onTop] = document.elementsFromPoint(box.left + box.width / HALF, box.top + box.height / HALF).filter((element) => opacityOf(element) > 0);
  return line === onTop ? problems : [...problems, "verdeckt"];
}

function problemsOnPhone(wordings, lang) {
  const seen = wordings.map((wording) => [`„${wording}“`, problemsOf(partSaying(wording))]);
  const { hangUp } = WORDS[lang];
  seen.push([`Knopf „${hangUp}“`, problemsOf(phoneButton(hangUp), { text: false })]);
  return seen.flatMap(([part, problems]) => problems.map((problem) => `${part} ${problem}`));
}

export const CALL_FUNCTIONS = [
  `const WORDS = ${JSON.stringify(WORDS)}; const MIN_FONT_PX = ${MIN_FONT_PX};`, ...CALLER_FUNCTIONS, isInWindow, markPhone, phoneButton, textOnPhone, saysOnPhone, isRinging,
  isShownInCall, isInCall, textPartsOfPhone, clockSeconds, watchClock, callerIsSteady, placeOfKnob, knobAtRest, looksOfFocusedButton, centerOfButton, clickLikeTalkBackInChrome,
  drawnScale, problemsOf, partSaying, problemsOfCaller, problemsOnPhone,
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

export async function assertMicrophoneOff(tab) {
  await tab.until("Das Mikrofon ist aus, alle Spuren sind beendet", "window.elevenLabs.openMicrophones() === 0");
}

export async function assertCallEnded(tab) {
  await tab.until("Das Gespräch bei ElevenLabs ist beendet", `window.elevenLabs.lastCall()?.state === "beendet"`);
  await assertMicrophoneOff(tab);
}

export function hermes(tab, does) {
  return tab.evaluate(`window.elevenLabs.lastCall().${does}`);
}

export const HANGS_UP = `end({ reason: "agent", context: { type: "end_call", reason: "Agent ended the call" } })`;
export const DROPS = `end({ reason: "error", message: "LiveKit connection state changed to disconnected", context: { type: "connection_state_changed" } })`;
export const REACHES_ITS_LIMIT = `end({ reason: "error", message: "Maximum duration exceeded", context: { type: "max_duration_exceeded" } })`;

export function says(sentence) {
  return `says(${JSON.stringify(sentence)})`;
}

export function buttonNames(nodes) {
  return nodes.filter((node) => node.role === "button").map((node) => node.name);
}

export function callTools(scope, { phoneInWindow = "center", functions = [] } = {}) {
  function onStart(call) {
    return inPage(call, { scope, functions: [...CALL_FUNCTIONS, ...functions] });
  }

  function ask(tab, call) {
    return tab.evaluate(onStart(call));
  }

  async function waitUntilRinging(tab, lang = "en") {
    await tab.until(`Das Telefon klingelt und hat einen Knopf „${WORDS[lang].answer}“`, onStart(`isRinging("${lang}")`));
  }

  async function waitForState(tab, state, lang = "en") {
    await tab.until(`Am Telefon stehen „${WORDS[lang][state]}“ und der Knopf „${WORDS[lang].hangUp}“`, onStart(`isShownInCall("${state}", "${lang}")`));
  }

  async function waitForText(tab, wording) {
    await tab.until(`Am Telefon steht „${wording}“`, onStart(`saysOnPhone(${JSON.stringify(wording)})`));
  }

  async function answerAtOnce(tab, lang = "en") {
    await ask(tab, `phoneButton(${JSON.stringify(WORDS[lang].answer)}).click()`);
  }

  async function hangUpAtOnce(tab, lang = "en") {
    const button = `phoneButton(${JSON.stringify(WORDS[lang].hangUp)})`;
    await tab.until(`Am Telefon ist der Knopf „${WORDS[lang].hangUp}“`, onStart(`Boolean(${button})`));
    await ask(tab, `${button}.click()`);
  }

  async function openRingingPhone(tab) {
    assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
    assert.ok(await tab.evaluate(clickByText('[role="dialog"] button', "Necessary only")), "Die Cookie-Karte hat keinen Knopf „Necessary only“");
    await showRingingPhone(tab);
  }

  async function reloadRingingPhone(tab) {
    await tab.reload();
    await showRingingPhone(tab);
  }

  async function showRingingPhone(tab) {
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

  return { onStart, ask, waitUntilRinging, waitForState, waitForText, answerAtOnce, hangUpAtOnce, openRingingPhone, reloadRingingPhone, pullKnob, waitForFocus };
}
