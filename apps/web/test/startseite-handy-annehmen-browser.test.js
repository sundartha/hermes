import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import {
  assertClockRan, buttonNames, CALL_FUNCTIONS, callTools, CLOSE_PX, FINGER, isInCall, isRinging, problemsOf, saysOnPhone, textPartsOfPhone, WORDS,
} from "./gespraech-im-browser.js";
import { assertClean, findChrome, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { ASSISTANT_OF_LOGO, assistantInHeadline, PHONE_UNDER_TEST } from "./startbildschirm-im-browser.js";
import { HALF, inPage, inScope } from "./startseite-im-browser.js";
import { SKIPPABLE_TIME } from "./zeit-ueberspringen.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 664 });

const [FIRST_SENTENCE] = WORDS.en.sentences;
const FULL_WAY = 1;
const TOO_SHORT = 0.3;
const IN_ORDER = Object.values(ASSISTANT_OF_LOGO);
const START = '[data-fassung="desktop"] [data-anker="top"]';
const SHORT_SLIDE_TEXT = "Answer";
const PHONE_NODE = `document.querySelector(${JSON.stringify(PHONE_UNDER_TEST)})`;

function stageOnPhone() {
  if (saysOnPhone(WORDS.en.ended)) return "beendet";
  if (isInCall("en")) return "Gespräch";
  if (!isRinging("en")) return null;
  const caller = assistantInHeadline();
  return caller && `${caller} ruft an`;
}

function watchStages() {
  window.stagesSeen = [];
  window.callersInCall = [];
  const look = () => {
    const stage = stageOnPhone();
    if (stage && stage !== window.stagesSeen.at(-1)) window.stagesSeen.push(stage);
    const caller = assistantInHeadline();
    if (stage === "Gespräch" && caller && !window.callersInCall.includes(caller)) window.callersInCall.push(caller);
    requestAnimationFrame(look);
  };
  look();
}

function centerOfSlideText() {
  const text = textPartsOfPhone().findLast((element) => shownText(element) === SHORT_SLIDE_TEXT);
  const box = text.getBoundingClientRect();
  return { left: box.left + box.width / HALF, top: box.top + box.height / HALF };
}

function headlineProblems() {
  return problemsOf(inScope("h1")[0]);
}

const FUNCTIONS = [...CALL_FUNCTIONS, stageOnPhone, watchStages, centerOfSlideText, headlineProblems, `const SHORT_SLIDE_TEXT = "${SHORT_SLIDE_TEXT}";`];
const { ask, waitForCall, waitForText, playToTheEnd, answerAtOnce, openRingingPhone, pullKnob, waitForFocus, waitUntilRinging } = callTools(START, { phoneInWindow: "nearest" });

function onStart(call) {
  return inPage(call, { scope: START, functions: FUNCTIONS });
}

function askHere(tab, call) {
  return tab.evaluate(onStart(call));
}

async function tap(tab, spot) {
  await FINGER.press(tab, spot);
  await FINGER.release(tab, spot);
}

async function hangUp(tab) {
  await tap(tab, await ask(tab, `centerOfButton(${JSON.stringify(WORDS.en.hangUp)})`));
}

async function waitForNextCall(tab) {
  await tab.until("Nach „Call ended“ klingelt das Handy wieder", `window.stagesSeen.includes("beendet") && window.stagesSeen.at(-1).endsWith("ruft an")`);
}

async function assertNextAssistantCalls(tab) {
  const [caller, ...others] = await tab.evaluate("window.callersInCall");
  assert.deepEqual(others, [], "Der Assistent in der Überschrift wechselt mitten im Gespräch");
  const next = IN_ORDER[(IN_ORDER.indexOf(caller) + 1) % IN_ORDER.length];
  assert.deepEqual(await tab.evaluate("window.stagesSeen"), ["Gespräch", "beendet", `${next} ruft an`], `Nach dem Gespräch mit ${caller} folgt nicht „Call ended“ und dann der Anruf von ${next}`);
}

function answerTests(onPhone) {
  test("Zieht man den Knopf mit dem Finger nach rechts, beginnt das Gespräch, und die Zeit läuft ab 0:00. Ist der Beispielanruf vorbei, steht „Call ended“ da, und der nächste Assistent ruft an", () =>
    onPhone({}, async (tab) => {
      await ask(tab, "watchClock()");
      const pull = await pullKnob(tab, FINGER, FULL_WAY);
      await pull.release();
      await waitForCall(tab);
      await askHere(tab, "watchStages()");
      await waitForText(tab, FIRST_SENTENCE);
      await tab.until("Die Uhr zeigt die zweite Sekunde", "window.clockSeen.at(-1).seconds >= 2");
      await playToTheEnd(tab);
      await waitForNextCall(tab);

      assertClockRan(await tab.evaluate("window.clockSeen"));
      await assertNextAssistantCalls(tab);
      await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
    }));

  test("Der Knopf folgt dem Finger. Lässt man auf halbem Weg los, springt er zurück, und das Handy klingelt weiter", () =>
    onPhone({}, async (tab) => {
      const pull = await pullKnob(tab, FINGER, TOO_SHORT);
      const moved = (await ask(tab, "placeOfKnob()")).left - pull.start.left;
      const pulled = pull.end.left - pull.start.left;
      assert.ok(Math.abs(moved - pulled) <= CLOSE_PX, `Der Finger zieht ${Math.round(pulled)} px weit, der Knopf folgt ${Math.round(moved)} px`);
      await ask(tab, "watchAssistants()");
      await pull.release();
      await tab.until("Der Knopf steht wieder am Anfang", onStart(`Math.abs(placeOfKnob().left - ${pull.start.left}) <= ${CLOSE_PX}`));
      await tab.until("Nach dem Loslassen ruft der nächste Assistent an", "window.callsSeen.length > 1");
      assert.ok(await ask(tab, `Boolean(phoneButton(${JSON.stringify(WORDS.en.answer)})) && !isInCall("en")`), "Der Anruf ist angenommen, obwohl der Knopf nicht am Ende war");
    }));

  const spots = {
    "den grünen Hörer": (tab) => ask(tab, "placeOfKnob()"),
    "„Answer“ im Schieber": (tab) => askHere(tab, "centerOfSlideText()"),
  };
  for (const [name, find] of Object.entries(spots)) {
    test(`Tippt man ${name} nur an, beginnt das Gespräch auch`, () =>
      onPhone({}, async (tab) => {
        await ask(tab, "knobAtRest()");
        await tap(tab, await find(tab));
        await waitForCall(tab);
      }));
  }

  test("Legt man auf, steht kurz „Call ended“ da, der nächste Assistent ruft an, und dessen Anruf beginnt wieder bei 0:00, ohne den Satz aus dem alten", () =>
    onPhone({}, async (tab) => {
      await answerAtOnce(tab);
      await waitForCall(tab);
      await askHere(tab, "watchStages()");
      await waitForText(tab, FIRST_SENTENCE);
      await hangUp(tab);
      await waitForNextCall(tab);
      await assertNextAssistantCalls(tab);

      await ask(tab, "watchClock()");
      const again = await pullKnob(tab, FINGER, FULL_WAY);
      await again.release();
      await waitForCall(tab);
      assert.ok(!(await ask(tab, `saysOnPhone(${JSON.stringify(FIRST_SENTENCE)})`)), "Im zweiten Anruf steht noch der Satz aus dem ersten");
      await tab.until("Die Uhr des zweiten Anrufs läuft", "window.clockSeen.at(-1)?.seconds >= 1");
      assertClockRan(await tab.evaluate("window.clockSeen"));
    }));
}

const WAYS_WITHOUT_TOUCH = [
  { name: "Enter", key: "Enter" },
  { name: "Leertaste", key: "Space" },
  { name: "Pfeil rechts", key: "ArrowRight" },
  { name: "dem Klick eines Vorleseprogramms" },
];

function accessTests(onPhone) {
  for (const { name, key } of WAYS_WITHOUT_TOUCH) {
    test(`Mit ${name} nimmt man an. Der Fokus liegt dann sichtbar auf „Hang up“, nach dem Auflegen wieder auf „Answer call“, und vorgelesen wird immer nur der Knopf, der gerade gilt`, () =>
      onPhone({}, async (tab) => {
        assert.deepEqual(buttonNames(await tab.readAloud(PHONE_NODE)), [WORDS.en.answer], "Vorgelesene Knöpfe am klingelnden Handy");
        await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
        if (key) await tab.press(key);
        else await ask(tab, "document.activeElement.click()");

        await waitForCall(tab);
        await waitForFocus(tab, WORDS.en.hangUp);
        await tab.settle();
        assert.deepEqual(buttonNames(await tab.readAloud(PHONE_NODE)).sort(), [WORDS.en.hangUp, WORDS.en.sound], "Vorgelesene Knöpfe im Gespräch");
        if (key) {
          const { focused, resting } = await ask(tab, "looksOfFocusedButton()");
          assert.notEqual(focused, resting, "„Hang up“ zeigt den Fokus nicht");
        }

        await tab.press("Enter");
        await waitUntilRinging(tab);
        await waitForFocus(tab, WORDS.en.answer);
      }));
  }

  test("Mit „weniger Bewegung“ läuft das Gespräch ohne Animation. Danach steht „Call ended“ da, und es klingelt weiter Claude", () =>
    onPhone({ reducedMotion: true }, async (tab) => {
      await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
      await tab.press("Enter");
      await waitForCall(tab);
      await askHere(tab, "watchStages()");
      await waitForText(tab, FIRST_SENTENCE);
      await tab.settle();
      await playToTheEnd(tab);
      await waitForNextCall(tab);
      assert.deepEqual(await tab.evaluate("window.stagesSeen"), ["Gespräch", "beendet", "Claude ruft an"], "Nach dem Gespräch klingelt nicht wieder Claude");
      await waitForFocus(tab, WORDS.en.answer);
      assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ liefen Animationen");
    }));
}

async function preferMotion(tab, value) {
  await tab.evaluate(`matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", () => { window.pageKnowsMotion = true; }, { once: true })`);
  await tab.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value }] });
  await tab.until("Der Browser hat der Seite die neue Einstellung gemeldet", "window.pageKnowsMotion === true");
}

function motionChangeTests(onPhone) {
  for (const { change, before, afterwards } of [
    { change: "aus", before: true, afterwards: "no-preference" },
    { change: "ein", before: false, afterwards: "reduce" },
  ]) {
    test(`Schaltet man „weniger Bewegung“ während des Besuchs ${change}, klingelt das Handy nach dem Auflegen wieder, und man kann noch einmal annehmen`, () =>
      onPhone({ reducedMotion: before }, async (tab) => {
        await preferMotion(tab, afterwards);
        await answerAtOnce(tab);
        await waitForCall(tab);
        await askHere(tab, "watchStages()");
        await hangUp(tab);
        await waitForNextCall(tab);
        await answerAtOnce(tab);
        await waitForCall(tab);
      }));
  }

  test("Schaltet man „weniger Bewegung“ während des Besuchs ein, wenn das Handy nach dem Auflegen gerade dunkel ist, klingelt es trotzdem wieder, und man kann noch einmal annehmen", () =>
    onPhone({}, async (tab) => {
      await answerAtOnce(tab);
      await waitForCall(tab);
      await askHere(tab, "watchStages()");
      await hangUp(tab);
      await tab.until("„Call ended“ ist wieder weg", onStart(`window.stagesSeen.includes("beendet") && stageOnPhone() !== "beendet"`));
      await preferMotion(tab, "reduce");
      await waitForNextCall(tab);
      await answerAtOnce(tab);
      await waitForCall(tab);
    }));
}

describe("Startseite auf dem Handy: Annehmen und Auflegen", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-handy-annehmen-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onPhone(options, check) {
    const tab = await browser.openTab({ touch: true, ...PHONE, beforeScripts: [SKIPPABLE_TIME], ...options });
    try {
      await openRingingPhone(tab);
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    } finally {
      await tab.close();
    }
  }

  answerTests(onPhone);
  accessTests(onPhone);
  motionChangeTests(onPhone);
});
