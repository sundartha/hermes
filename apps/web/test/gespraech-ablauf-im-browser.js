import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { answerLibraryWith, ELEVENLABS, ELEVENLABS_API, libraryPaths, SKIPPABLE_TIME, STORAGE_BLOCKED, STORAGE_REFUSES, whatReachesTheAgent, withReplacedLibrary } from "./elevenlabs-nachbau.js";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import {
  assertCallEnded, assertClockRan, assertMicrophoneOff, callTools, DROPS, HANGS_UP, hermes, REACHES_ITS_LIMIT, says, saysOnPhone, SENTENCE, WORDS,
} from "./gespraech-im-browser.js";
import { assertClean, findChrome, isShown, NO_ANSWER, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { PHONE_UNDER_TEST, phoneOnStart } from "./startbildschirm-im-browser.js";
import { chooseLanguage, DESKTOP_VERSION, HALF, isClipped, isCovered } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const CHROME = findChrome();
export const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const AGENT = "agent_7601mama9pk4ehjb8jbtzhg5vcps";
const TOKEN_PATH = "/v1/convai/conversation/token";
const SERVER_ERROR = 500;
const LONGEST_CALL_S = 150;
const LATE_BY_AT_MOST_S = 3;
const SOME_SECONDS = 10;
const ERROR_STAYS_MS = Object.freeze({ least: 6000, most: 10_000 });
const CALLS_PER_DAY = 3;
const CALL_COUNTER = "hermes-gespraeche";
const VISITORS_TIMEZONE = "Europe/Berlin";
const MORNING = "2040-05-10T08:00";
const LATE_EVENING = "2040-05-10T23:30";
const JUST_AFTER_MIDNIGHT = "2040-05-11T00:30";
const WHEEL_STEP_PX = 40;
const MOST_WHEEL_STEPS = 40;
export const PHONE_NODE = `document.querySelector(${JSON.stringify(PHONE_UNDER_TEST)})`;
const LONG_ANSWER_CHARACTERS = 400;
const LONG_ANSWER = `${"Anfang".padEnd(LONG_ANSWER_CHARACTERS - "Ende.".length, " und dann frage ich für dich in der Praxis nach einem Termin")}Ende.`;

export const HANDY = Object.freeze({
  scope: '[data-fassung="handy"] [data-anker="top"]',
  window: { width: 390, height: 664, touch: true },
  phoneInWindow: "nearest",
  sizes: [{ width: 430, height: 740 }, { width: 390, height: 664 }, { width: 375, height: 553 }, { width: 320, height: 568 }],
});
export const DESKTOP = Object.freeze({
  scope: DESKTOP_VERSION,
  window: { width: 1280, height: 800 },
  phoneInWindow: "center",
  sizes: [{ width: 768, height: 1024 }, { width: 1024, height: 768 }, { width: 1280, height: 800 }, { width: 1366, height: 650 }, { width: 1920, height: 1080 }],
});

function watchAnnouncements() {
  window.announced = [];
  const spokenPartOf = (node) => {
    if (node.nodeType === Node.TEXT_NODE) return node.data;
    if (node.nodeType !== Node.ELEMENT_NODE || node.getAttribute("aria-hidden") === "true") return "";
    return [...node.childNodes].map(spokenPartOf).join("");
  };
  const REGION = '[aria-live], [role="status"], [role="alert"], [role="log"]';
  const announce = (records) => {
    const regions = new Set(records.map(({ target }) => (target.closest ? target : target.parentElement)?.closest(REGION)));
    for (const record of records) for (const added of record.addedNodes) if (added.matches?.(REGION)) regions.add(added);
    for (const region of regions) {
      const text = region && region.getAttribute("aria-live") !== "off" && spokenPartOf(region).replace(/\s+/g, " ").trim();
      if (text) window.announced.push(text);
    }
  };
  new MutationObserver(announce).observe(phoneOnStart(), { childList: true, characterData: true, subtree: true });
}

function watchErrorSentence(sentence) {
  const seen = { from: null, until: null };
  window.errorSeen = seen;
  const look = () => {
    const shown = saysOnPhone(sentence);
    if (shown) seen.from ??= performance.now();
    if (!shown && seen.from !== null) seen.until = performance.now();
    else requestAnimationFrame(look);
  };
  look();
}

function watchForOldCall() {
  window.leftoversSeen = [];
  const look = () => {
    const shown = ["listening", "speaking", "noCall", "unreachable", "dropped"].filter((state) => saysOnPhone(WORDS.en[state]));
    window.leftoversSeen.push(...shown.filter((state) => !window.leftoversSeen.includes(state)));
    requestAnimationFrame(look);
  };
  look();
}

function wordBoxOf(word) {
  const walker = document.createTreeWalker(phoneOnStart(), NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const { currentNode: node } = walker;
    const at = node.data.indexOf(word);
    if (at < 0 || !isShown(node.parentElement) || node.parentElement.getBoundingClientRect().height <= 1) continue;
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + word.length);
    const box = range.getBoundingClientRect();
    return { box, holder: node.parentElement };
  }
  return null;
}

function canReadWord(word) {
  const found = wordBoxOf(word);
  return Boolean(found) && !isClipped(found.holder, found.box) && !isCovered(found.holder, found.box);
}

function placeOfAnswer() {
  const { holder } = wordBoxOf("Anfang");
  let field = holder;
  while (field.scrollHeight <= field.clientHeight && !field.matches("button, body")) field = field.parentElement;
  const box = (field.matches("body") ? holder : field).getBoundingClientRect();
  return { left: box.left + box.width / HALF, top: box.top + box.height / HALF };
}

const FUNCTIONS = [watchAnnouncements, watchErrorSentence, watchForOldCall, wordBoxOf, canReadWord, placeOfAnswer];

function withoutQuotes(text) {
  return text.replace(/[“”„]/g, "").trim();
}

function reachesElevenLabs(tab) {
  return tab.requests.filter((url) => new URL(url).hostname.endsWith("elevenlabs.io"));
}

function assertCleanCall(tab) {
  return assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
}

async function scrollPhoneAway(tab) {
  await tab.evaluate(`scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })`);
  await tab.settle();
  assert.ok(await tab.evaluate(`${PHONE_NODE}.getBoundingClientRect().bottom < 0`), "Das Telefon ist nach dem Scrollen noch im Fenster, der Test misst nichts");
}

export function callLater(tab) {
  return tab.evaluate(`window.elevenLabs.line = "steht später"`);
}

export async function waitUntilCalling(tab) {
  await tab.until("Die Seite baut ein Gespräch auf", "Boolean(window.elevenLabs.lastCall()?.connect)");
}

function beforeAnsweringTests({ inTab, tools, site }) {
  const { ask, waitUntilRinging, answerAtOnce, waitForState } = tools;

  test("Wer nicht annimmt, wird nicht nach dem Mikrofon gefragt, und die Seite lädt weder die Gesprächsbibliothek noch etwas von ElevenLabs", () =>
    inTab({}, async (tab) => {
      const library = libraryPaths(site().distDir);
      const loadedLibrary = () => tab.requests.filter((url) => library.includes(new URL(url).pathname));
      await scrollPhoneAway(tab);
      await tab.evaluate(`${PHONE_NODE}.scrollIntoView({ block: "center", behavior: "instant" })`);
      await waitUntilRinging(tab);
      assert.deepEqual(loadedLibrary(), [], "Die Bibliothek wird schon vor dem Annehmen geladen");
      assert.deepEqual(reachesElevenLabs(tab), [], "Vor dem Annehmen geht etwas an ElevenLabs");
      assert.deepEqual(await tab.evaluate("window.elevenLabs.questions"), [], "Die Seite fragt vor dem Annehmen nach dem Mikrofon");

      await answerAtOnce(tab);
      await waitForState(tab, "listening");
      assert.equal(loadedLibrary().length > 0, true, "Auch nach dem Annehmen lädt die Bibliothek nicht, der Test misst nichts");
    }));

  test("Am klingelnden Telefon steht sichtbar, dass ein KI-Assistent anruft, in beiden Sprachen", () =>
    inTab({}, async (tab) => {
      for (const lang of ["en", "de"]) {
        await chooseLanguage(tab, lang);
        await waitUntilRinging(tab, lang);
        assert.deepEqual(await ask(tab, `problemsOfCaller("${lang}")`), [], `„${WORDS[lang].caller}“ am klingelnden Telefon`);
      }
    }));
}

function talkTests({ inTab, tools }) {
  const { ask, waitForState, waitForText, answerAtOnce, hangUpAtOnce, waitUntilRinging } = tools;

  test("Nach dem Annehmen fragt der Browser nach dem Mikrofon, und „connecting …“ steht da. Steht die Leitung, läuft die Uhr ab 0:00, und das Telefon zeigt, ob Hermes zuhört oder spricht, und was er sagt", () =>
    inTab({}, async (tab) => {
      await callLater(tab);
      await ask(tab, "watchClock()");
      await answerAtOnce(tab);
      await waitForState(tab, "connecting");
      await waitUntilCalling(tab);
      const questions = await tab.evaluate("window.elevenLabs.questions");
      assert.equal(questions.length, 1, "Der Browser fragt nicht genau einmal nach dem Mikrofon");
      assert.ok(questions[0].audio && !questions[0].video, `Gefragt wird nicht nur nach dem Mikrofon: ${JSON.stringify(questions[0])}`);
      assert.deepEqual(await tab.evaluate("window.clockSeen"), [], "Die Uhr läuft, bevor die Leitung steht");

      await hermes(tab, "connect()");
      await waitForState(tab, "listening");
      await hermes(tab, says(SENTENCE.en));
      await waitForState(tab, "speaking");
      await waitForText(tab, WORDS.en.quoted(SENTENCE.en));
      await hermes(tab, `mode("listening")`);
      await waitForState(tab, "listening");
      await hermes(tab, `hears("My own words")`);
      await tab.until("Die Uhr zeigt die zweite Sekunde", "window.clockSeen.at(-1)?.seconds >= 2");
      assert.ok(!(await ask(tab, `saysOnPhone("My own words")`)), "Am Telefon stehen die Worte des Besuchers, als hätte Hermes sie gesagt");
      assertClockRan(await tab.evaluate("window.clockSeen"));
      await assertCleanCall(tab);
    }));

  for (const lang of ["en", "de"]) {
    test(`Auf der Seite in „${lang}“ geht das Gespräch an den Website-Agenten, und mitgeschickt wird nur diese Sprache`, () =>
      inTab({}, async (tab) => {
        await chooseLanguage(tab, lang);
        await waitUntilRinging(tab, lang);
        await answerAtOnce(tab, lang);
        await waitForState(tab, "listening", lang);
        assert.deepEqual(await tab.evaluate(`(${whatReachesTheAgent})()`), { agentId: AGENT, overrides: { agent: { language: lang } } });
      }));
  }

  test("Der Ton-Baustein der Bibliothek lädt unter der ausgelieferten Inhaltsrichtlinie, und der Browser meldet im ganzen Gespräch keinen Verstoß", () =>
    inTab({}, async (tab) => {
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
      assert.equal(await tab.evaluate("window.elevenLabs.lastCall().audioWorklet"), "geladen", "Ohne den Baustein fehlt der Bibliothek der Ton von Hermes");
      await hangUpAtOnce(tab);
      await waitUntilRinging(tab);
      await assertCleanCall(tab);
    }));

  test("Meldet die Bibliothek eine Kleinigkeit, nach der das Gespräch weiterläuft, bleibt es am Telefon ein laufendes Gespräch", () =>
    inTab({}, async (tab) => {
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
      await hermes(tab, `options.onError?.("Server error: tool call failed", {})`);
      await hermes(tab, says(SENTENCE.en));
      await waitForState(tab, "speaking");
      await waitForText(tab, SENTENCE.en);
      assert.equal(await tab.evaluate("window.elevenLabs.lastCall().state"), "läuft");
    }));

}

function textTests({ inTab, tools }) {
  const { ask, waitForState, waitForText, answerAtOnce, hangUpAtOnce } = tools;

  test("Wechselt man im Gespräch die Sprache, wechseln Stand, Knopf und Fehlersatz sofort, und dasselbe Gespräch läuft weiter", () =>
    inTab({}, async (tab) => {
      await callLater(tab);
      await answerAtOnce(tab);
      await waitForState(tab, "connecting");
      await chooseLanguage(tab, "de");
      await waitForState(tab, "connecting", "de");
      await waitUntilCalling(tab);
      await hermes(tab, "connect()");
      await waitForState(tab, "listening", "de");
      await chooseLanguage(tab, "en");
      await waitForState(tab, "listening", "en");
      await hermes(tab, says(SENTENCE.en));
      await waitForState(tab, "speaking", "en");
      await chooseLanguage(tab, "de");
      await waitForState(tab, "speaking", "de");
      await waitForText(tab, SENTENCE.en);
      assert.deepEqual(await tab.evaluate("window.elevenLabs.calls.map(({ state }) => state)"), ["läuft"], "Der Sprachwechsel beendet das Gespräch oder beginnt ein neues");
      await hermes(tab, DROPS);
      await waitForText(tab, WORDS.de.dropped);
      await chooseLanguage(tab, "en");
      await waitForText(tab, WORDS.en.dropped);
      await waitForText(tab, WORDS.en.noCall);
    }));

  test("Eine Antwort von 400 Zeichen ist im Textfeld ganz lesbar, und Stand und „Hang up“ bleiben dabei sichtbar", () =>
    inTab({}, async (tab) => {
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
      await hermes(tab, says(LONG_ANSWER));
      await waitForState(tab, "speaking");
      await tab.settle();
      const assertStillUsable = async () => assert.deepEqual(await ask(tab, `problemsOnPhone(["${WORDS.en.speaking}"], "en")`), []);
      await assertStillUsable();
      assert.ok(await ask(tab, `canReadWord("Anfang")`), "Der Anfang der Antwort ist nicht zu sehen");
      const spot = await ask(tab, "placeOfAnswer()");
      for (let step = 0; step < MOST_WHEEL_STEPS && !(await ask(tab, `canReadWord("Ende.")`)); step += 1) {
        await tab.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", "x": spot.left, "y": spot.top, deltaX: 0, deltaY: WHEEL_STEP_PX });
        await tab.settle();
      }
      assert.ok(await ask(tab, `canReadWord("Ende.")`), "Das Ende der Antwort ist auch durch Scrollen im Textfeld nicht zu erreichen");
      await assertStillUsable();
      await hangUpAtOnce(tab);
      await assertCallEnded(tab);
    }));

  test("Ein Vorleseprogramm sagt Hermes' Worte nicht an, den Satz nach einem Abriss schon. Beim Durchgehen liest es Hermes' Worte als einen Satz", () =>
    inTab({}, async (tab) => {
      await ask(tab, "watchAnnouncements()");
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
      await hermes(tab, says(SENTENCE.en));
      await waitForText(tab, SENTENCE.en);
      const texts = (await tab.readAloud(PHONE_NODE)).filter(({ role }) => role === "StaticText").map(({ name }) => withoutQuotes(name));
      assert.deepEqual(texts.filter((text) => text && SENTENCE.en.includes(text)), [SENTENCE.en], "Hermes' Satz besteht für Vorleseprogramme nicht aus genau einem Stück");
      await hermes(tab, DROPS);
      await waitForText(tab, WORDS.en.dropped);
      const announced = await tab.evaluate("window.announced");
      assert.deepEqual(announced.filter((text) => text.includes(SENTENCE.en)), [], "Das Vorleseprogramm redet ins Gespräch hinein");
      assert.ok(announced.some((text) => text.includes(WORDS.en.dropped)), `Der Fehlersatz wird nicht angesagt, angesagt wurde: ${announced.join(" | ") || "nichts"}`);
    }));
}

function hangUpTests({ inTab, tools }) {
  const { ask, waitForState, waitForText, answerAtOnce, hangUpAtOnce, waitUntilRinging } = tools;

  test("„Hang up“ beendet das Gespräch und schaltet das Mikrofon aus. Kurz steht „Call ended“ da, dann klingelt es wieder", () =>
    inTab({}, async (tab) => {
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
      assert.ok((await tab.evaluate("window.elevenLabs.openMicrophones()")) > 0, "Im Gespräch ist kein Mikrofon offen, der Test misst nichts");
      await hangUpAtOnce(tab);
      await waitForText(tab, WORDS.en.ended);
      await assertCallEnded(tab);
      await waitUntilRinging(tab);
    }));

  test("Legt man auf, während der Browser noch nach dem Mikrofon fragt, beginnt auch nach der Erlaubnis kein Gespräch, und das Mikrofon bleibt aus", () =>
    inTab({}, async (tab) => {
      await tab.evaluate(`window.elevenLabs.permission = "später"`);
      await answerAtOnce(tab);
      await waitForState(tab, "connecting");
      await tab.until("Der Browser fragt nach dem Mikrofon", "window.elevenLabs.questions.length === 1");
      await hangUpAtOnce(tab);
      await waitUntilRinging(tab);
      await ask(tab, "watchForOldCall()");
      await tab.evaluate("window.elevenLabs.allowMicrophone()");
      await tab.settle();
      await assertMicrophoneOff(tab);
      assert.equal(await tab.evaluate("window.elevenLabs.calls.length"), 0, "Nach dem Auflegen geht noch ein Gespräch an ElevenLabs");
      assert.deepEqual(await tab.evaluate("window.leftoversSeen"), [], "Vom aufgelegten Anruf erscheint noch etwas am Telefon");
    }));

  for (const { what, outcome, state } of [
    { what: "steht die Leitung danach doch noch, wird sie sofort beendet", outcome: "connect()", state: "beendet" },
    { what: "scheitert die Verbindung danach", outcome: "refuse()", state: "gescheitert" },
  ]) {
    test(`Legt man während „connecting …“ auf, klingelt es wieder. Und ${what}: Das Mikrofon ist aus, und am Telefon erscheint nichts mehr davon`, () =>
      inTab({}, async (tab) => {
        await callLater(tab);
        await answerAtOnce(tab);
        await waitForState(tab, "connecting");
        await waitUntilCalling(tab);
        await hangUpAtOnce(tab);
        await waitUntilRinging(tab);
        await ask(tab, "watchForOldCall()");
        await hermes(tab, outcome);
        await tab.until(`Das aufgelegte Gespräch ist ${state}`, `window.elevenLabs.lastCall().state === "${state}"`);
        await assertMicrophoneOff(tab);
        await tab.settle();
        assert.deepEqual(await tab.evaluate("window.leftoversSeen"), [], "Vom aufgelegten Anruf erscheint noch etwas am Telefon");
      }));
  }

  test("Nimmt man nach dem Auflegen gleich wieder an, stört die verspätete Leitung des ersten Anrufs den zweiten nicht", () =>
    inTab({}, async (tab) => {
      await callLater(tab);
      await answerAtOnce(tab);
      await waitUntilCalling(tab);
      await hangUpAtOnce(tab);
      await waitUntilRinging(tab);
      await tab.evaluate(`window.elevenLabs.line = "steht sofort"`);
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
      await tab.evaluate("window.elevenLabs.calls[0].connect()");
      await tab.until("Der erste Anruf ist beendet", `window.elevenLabs.calls[0].state === "beendet"`);
      await hermes(tab, says(SENTENCE.en));
      await waitForText(tab, SENTENCE.en);
      assert.equal(await tab.evaluate("window.elevenLabs.calls[1].state"), "läuft", "Der zweite Anruf ist mit dem ersten beendet worden");
    }));

  test("Scrollt man das Telefon ganz aus dem Fenster, endet das Gespräch, und das Mikrofon ist aus. Kommt man zurück, klingelt es, und man kann wieder annehmen", () =>
    inTab({}, async (tab) => {
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
      await scrollPhoneAway(tab);
      await assertCallEnded(tab);
      await tab.evaluate(`${PHONE_NODE}.scrollIntoView({ block: "center", behavior: "instant" })`);
      await waitUntilRinging(tab);
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
    }));
}

function endTests({ inTab, tools }) {
  const { ask, waitForState, waitForText, answerAtOnce, hangUpAtOnce, waitUntilRinging } = tools;

  test("150 Sekunden, nachdem die Leitung steht, endet das Gespräch, vorher nicht. Es ist ein normales Ende: „Call ended“, dann klingelt es wieder", () =>
    inTab({ beforeScripts: [SKIPPABLE_TIME, ELEVENLABS] }, async (tab) => {
      await callLater(tab);
      await answerAtOnce(tab);
      await waitUntilCalling(tab);
      await tab.evaluate(`window.skipSeconds(${SOME_SECONDS + 1})`);
      await hermes(tab, "connect()");
      await waitForState(tab, "listening");
      await tab.evaluate(`window.skipSeconds(${LONGEST_CALL_S - SOME_SECONDS})`);
      await tab.settle();
      assert.equal(await tab.evaluate("window.elevenLabs.lastCall().state"), "läuft", "Das Gespräch endet schon vor 150 Sekunden");
      await ask(tab, "watchForOldCall()");
      await tab.evaluate(`window.skipSeconds(${SOME_SECONDS})`);
      await waitForText(tab, WORDS.en.ended);
      await assertCallEnded(tab);
      const seconds = await tab.evaluate("(({ startedAt, endedAt }) => (endedAt - startedAt) / 1000)(window.elevenLabs.lastCall())");
      assert.ok(seconds >= LONGEST_CALL_S - 1 && seconds <= LONGEST_CALL_S + LATE_BY_AT_MOST_S, `Das Gespräch dauerte ${seconds.toFixed(1)} s statt 150 s`);
      await waitUntilRinging(tab);
      const errors = (await tab.evaluate("window.leftoversSeen")).filter((state) => ["noCall", "unreachable", "dropped"].includes(state));
      assert.deepEqual(errors, [], "Das normale Ende sieht wie ein Fehler aus");
    }));

  for (const [who, does] of Object.entries({ "Legt Hermes auf": HANGS_UP, "Meldet der Agent seine Höchstdauer": REACHES_ITS_LIMIT })) {
    test(`${who}, ist das ein normales Ende: „Call ended“ ohne Fehlersatz, dann klingelt es wieder`, () =>
      inTab({}, async (tab) => {
        await answerAtOnce(tab);
        await waitForState(tab, "listening");
        await ask(tab, "watchForOldCall()");
        await hermes(tab, does);
        await waitForText(tab, WORDS.en.ended);
        await waitUntilRinging(tab);
        await assertMicrophoneOff(tab);
        const errors = (await tab.evaluate("window.leftoversSeen")).filter((state) => ["noCall", "unreachable", "dropped"].includes(state));
        assert.deepEqual(errors, [], "Das normale Ende sieht wie ein Fehler aus");
      }));
  }

  test("Kommt kein Gespräch zustande, stehen „No call“ und ein Satz dazu da. Nach etwa 7 Sekunden klingelt es wieder, und man kann noch einmal annehmen", () =>
    inTab({}, async (tab) => {
      await tab.evaluate(`window.elevenLabs.line = "kommt nicht zustande"`);
      await ask(tab, `watchErrorSentence(${JSON.stringify(WORDS.en.unreachable)})`);
      await answerAtOnce(tab);
      await waitForText(tab, WORDS.en.unreachable);
      await waitForText(tab, WORDS.en.noCall);
      await assertMicrophoneOff(tab);
      await waitUntilRinging(tab);
      const { from, until } = await tab.evaluate("window.errorSeen");
      const shownMs = until - from;
      assert.ok(shownMs >= ERROR_STAYS_MS.least && shownMs <= ERROR_STAYS_MS.most, `Der Satz steht ${Math.round(shownMs)} ms da statt etwa 7 Sekunden`);
      await tab.evaluate(`window.elevenLabs.line = "steht sofort"`);
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
    }));

  test("Reißt das Gespräch ab, stehen „No call“ und ein Satz dazu da, und das Mikrofon ist aus. Nach „Hang up“ klingelt es sofort wieder, und der nächste Anruf bleibt von der Wartezeit des Fehlers unberührt", () =>
    inTab({ beforeScripts: [SKIPPABLE_TIME, ELEVENLABS] }, async (tab) => {
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
      await hermes(tab, says(SENTENCE.en));
      await waitForText(tab, SENTENCE.en);
      await hermes(tab, DROPS);
      await waitForText(tab, WORDS.en.dropped);
      await waitForText(tab, WORDS.en.noCall);
      assert.ok(!(await ask(tab, `saysOnPhone(${JSON.stringify(SENTENCE.en)})`)), "Neben dem Fehlersatz steht noch Hermes' letzter Satz");
      await assertMicrophoneOff(tab);
      await hangUpAtOnce(tab);
      await waitUntilRinging(tab);
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
      await tab.evaluate(`window.skipSeconds(${SOME_SECONDS})`);
      await tab.settle();
      assert.equal(await tab.evaluate("window.elevenLabs.lastCall().state"), "läuft", "Die Wartezeit des alten Fehlers beendet den neuen Anruf");
    }));
}

function libraryTests({ inTab, tools, site }) {
  const { waitForText, answerAtOnce, waitUntilRinging, hangUpAtOnce } = tools;

  test("Lädt die Gesprächsbibliothek nicht, steht da, dass Hermes nicht erreichbar ist, und nach „Hang up“ klingelt es wieder", () =>
    inTab({ answer: answerLibraryWith(site().distDir, NO_ANSWER) }, async (tab) => {
      await answerAtOnce(tab);
      await waitForText(tab, WORDS.en.unreachable);
      await assertMicrophoneOff(tab);
      await hangUpAtOnce(tab);
      await waitUntilRinging(tab);
    }));

  test("Mit der echten Bibliothek fragt die Seite ElevenLabs nach dem Website-Agenten. Antwortet ElevenLabs mit einem Fehler, steht da, dass Hermes nicht erreichbar ist, und die Inhaltsrichtlinie ist eingehalten", () => {
    const refused = { status: SERVER_ERROR, headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" }, body: `{"detail":"down"}` };
    return inTab({ answer: ({ url }) => (new URL(url).hostname === ELEVENLABS_API ? refused : null) }, async (tab) => {
      await answerAtOnce(tab);
      await waitForText(tab, WORDS.en.unreachable);
      const asked = reachesElevenLabs(tab).map((url) => new URL(url));
      assert.deepEqual(asked.map(({ pathname, searchParams }) => [pathname, searchParams.get("agent_id")]), [[TOKEN_PATH, AGENT]], "Die Seite fragt ElevenLabs nicht genau einmal nach dem Website-Agenten");
      await assertMicrophoneOff(tab);
      await assertCleanCall(tab);
    });
  });
}

async function goOffline(tab, offline) {
  await tab.cdp("Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await tab.until(`Der Browser meldet ${offline ? "kein" : "wieder ein"} Netz`, `navigator.onLine === ${!offline}`);
}

const microphoneFailsWith = (name) => ({
  arises: (tab) => tab.evaluate(`window.elevenLabs.microphoneError = "${name}"`),
  isSolved: (tab) => tab.evaluate("window.elevenLabs.microphoneError = null"),
});

const OBSTACLES = [
  { what: "Lehnt man das Mikrofon ab", sentence: "notAllowed", ...microphoneFailsWith("NotAllowedError") },
  { what: "Hat das Gerät kein Mikrofon", sentence: "noMicrophone", ...microphoneFailsWith("NotFoundError") },
  { what: "Lässt sich das Mikrofon nicht öffnen", sentence: "microphoneFails", ...microphoneFailsWith("NotReadableError") },
  {
    what: "Kann der Browser kein Mikrofon nutzen",
    sentence: "unsupported",
    arises: (tab) => tab.evaluate(`void Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined })`),
    isSolved: (tab) => tab.evaluate("delete navigator.mediaDevices"),
  },
  { what: "Hat das Gerät kein Netz", sentence: "offline", arises: (tab) => goOffline(tab, true), isSolved: (tab) => goOffline(tab, false) },
];

function obstacleTests({ inTab, tools }) {
  const { waitForState, waitForText, answerAtOnce, hangUpAtOnce, waitUntilRinging } = tools;

  for (const { what, sentence, arises, isSolved } of OBSTACLES) {
    test(`${what}, steht genau das da, auf Englisch und Deutsch, und nichts geht an ElevenLabs. Danach klingelt es wieder, und ist das Hindernis weg, kann man sprechen`, () =>
      inTab({ beforeScripts: [SKIPPABLE_TIME, ELEVENLABS] }, async (tab) => {
        await arises(tab);
        await answerAtOnce(tab);
        await waitForText(tab, WORDS.en[sentence]);
        await waitForText(tab, WORDS.en.noCall);
        await chooseLanguage(tab, "de");
        await waitForText(tab, WORDS.de[sentence]);
        assert.equal(await tab.evaluate("window.elevenLabs.calls.length"), 0, "Trotz des Hindernisses geht ein Gespräch an ElevenLabs");
        assert.deepEqual(reachesElevenLabs(tab), [], "Trotz des Hindernisses geht eine Anfrage an ElevenLabs");
        await assertMicrophoneOff(tab);

        await tab.evaluate(`window.skipSeconds(${SOME_SECONDS})`);
        await waitUntilRinging(tab, "de");
        await isSolved(tab);
        await answerAtOnce(tab, "de");
        await waitForState(tab, "listening", "de");
      }));

    test(`${what}, und legt man nach dem Satz auf und nimmt ohne das Hindernis gleich wieder an, bleibt „Hang up“ im neuen Gespräch stehen und beendet Gespräch und Mikrofon`, () =>
      inTab({ beforeScripts: [SKIPPABLE_TIME, ELEVENLABS] }, async (tab) => {
        await arises(tab);
        await answerAtOnce(tab);
        await waitForText(tab, WORDS.en[sentence]);
        await hangUpAtOnce(tab);
        await waitUntilRinging(tab);
        await isSolved(tab);
        await answerAtOnce(tab);
        await waitForState(tab, "listening");
        await tab.evaluate(`window.skipSeconds(${SOME_SECONDS})`);
        await tab.settle();
        assert.equal(await tab.evaluate("window.elevenLabs.lastCall().state"), "läuft", "Die Wartezeit des alten Satzes beendet das neue Gespräch");
        await waitForState(tab, "listening");
        await hangUpAtOnce(tab);
        await assertCallEnded(tab);
      }));
  }

  test("Fällt das Netz erst während „connecting …“ aus, steht da, dass das Netz fehlt, und nicht, dass Hermes nicht erreichbar ist", () =>
    inTab({}, async (tab) => {
      await callLater(tab);
      await answerAtOnce(tab);
      await waitUntilCalling(tab);
      await goOffline(tab, true);
      await hermes(tab, "refuse()");
      await waitForText(tab, WORDS.en.offline);
      await assertMicrophoneOff(tab);
    }));
}

const WITH_SKIPPABLE_TIME = Object.freeze({ beforeScripts: [SKIPPABLE_TIME, ELEVENLABS] });

function dayTools({ waitForState, waitForText, answerAtOnce, waitUntilRinging }) {
  async function goTo(tab, localTime) {
    await tab.cdp("Emulation.setTimezoneOverride", { timezoneId: VISITORS_TIMEZONE });
    await tab.evaluate(`window.skipTo("${localTime}")`);
    await waitUntilRinging(tab);
  }

  async function talk(tab, times) {
    for (let call = 0; call < times; call += 1) {
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
      await hermes(tab, HANGS_UP);
      await waitUntilRinging(tab);
    }
  }

  async function assertEnoughForToday(tab) {
    const asked = () => tab.evaluate("({ microphone: window.elevenLabs.questions.length, calls: window.elevenLabs.calls.length })");
    const before = await asked();
    await answerAtOnce(tab);
    await waitForText(tab, WORDS.en.enough);
    await waitForText(tab, WORDS.en.noCall);
    assert.deepEqual(await asked(), before, "Obwohl für heute Schluss ist, fragt die Seite nach dem Mikrofon oder ruft ElevenLabs an");
  }

  return { goTo, talk, assertEnoughForToday };
}

function dailyLimitTests({ inTab, tools, site }) {
  const { ask, waitForState, waitForText, answerAtOnce, hangUpAtOnce, waitUntilRinging, reloadRingingPhone } = tools;
  const { goTo, talk, assertEnoughForToday } = dayTools(tools);

  test("Nach drei Gesprächen an einem Tag sagt die Seite bis Mitternacht freundlich, dass für heute Schluss ist, und es klingelt wieder. Am nächsten Tag des Besuchers kann man wieder sprechen", () =>
    inTab(WITH_SKIPPABLE_TIME, async (tab) => {
      await goTo(tab, MORNING);
      await talk(tab, CALLS_PER_DAY);
      await assertEnoughForToday(tab);
      await tab.evaluate(`window.skipSeconds(${SOME_SECONDS})`);
      await waitUntilRinging(tab);
      await goTo(tab, LATE_EVENING);
      await assertEnoughForToday(tab);
      await hangUpAtOnce(tab);
      await waitUntilRinging(tab);
      await goTo(tab, JUST_AFTER_MIDNIGHT);
      await talk(tab, 1);
    }));

  test("Legt man nach dem Satz, dass für heute Schluss ist, auf und nimmt gleich wieder an, steht er wieder etwa 7 Sekunden da", () =>
    inTab(WITH_SKIPPABLE_TIME, async (tab) => {
      await goTo(tab, MORNING);
      await talk(tab, CALLS_PER_DAY);
      await assertEnoughForToday(tab);
      await hangUpAtOnce(tab);
      await waitUntilRinging(tab);
      await ask(tab, `watchErrorSentence(${JSON.stringify(WORDS.en.enough)})`);
      await assertEnoughForToday(tab);
      await waitUntilRinging(tab);
      const { from, until } = await tab.evaluate("window.errorSeen");
      const shownMs = until - from;
      assert.ok(shownMs >= ERROR_STAYS_MS.least && shownMs <= ERROR_STAYS_MS.most, `Der zweite Satz steht ${Math.round(shownMs)} ms da statt etwa 7 Sekunden`);
    }));

  test("Auch nach dem Neuladen ist nach drei Gesprächen Schluss, selbst wenn das dritte noch lief. Der Browser merkt sich dafür nur den Eintrag, den die Datenschutzerklärung nennt", () =>
    inTab(WITH_SKIPPABLE_TIME, async (tab) => {
      await goTo(tab, MORNING);
      const entries = () => tab.evaluate("Object.keys(localStorage)");
      const beforeTalking = await entries();
      assert.ok(!beforeTalking.includes(CALL_COUNTER), "Der Browser merkt sich schon vor dem ersten Gespräch etwas dazu");
      await talk(tab, CALLS_PER_DAY - 1);
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
      assert.deepEqual((await entries()).filter((key) => !beforeTalking.includes(key)), [CALL_COUNTER], "Nach dem Gespräch steht nicht genau der genannte Eintrag im lokalen Speicher");

      const requestsBefore = tab.requests.length;
      await reloadRingingPhone(tab);
      await goTo(tab, MORNING);
      await assertEnoughForToday(tab);
      const library = libraryPaths(site().distDir);
      const loaded = tab.requests.slice(requestsBefore).filter((url) => library.includes(new URL(url).pathname));
      assert.deepEqual(loaded, [], "Obwohl für heute Schluss ist, lädt die Seite die Gesprächsbibliothek");
      assert.deepEqual(reachesElevenLabs(tab), [], "Obwohl für heute Schluss ist, geht etwas an ElevenLabs");
    }));

  test("Versuche, bei denen kein Gespräch zustande kam, zählen nicht mit: Danach gehen noch drei Gespräche, erst dann ist Schluss", () =>
    inTab(WITH_SKIPPABLE_TIME, async (tab) => {
      await goTo(tab, MORNING);
      const [notAllowed] = OBSTACLES;
      await notAllowed.arises(tab);
      await answerAtOnce(tab);
      await waitForText(tab, WORDS.en.noCall);
      await hangUpAtOnce(tab);
      await waitUntilRinging(tab);
      await notAllowed.isSolved(tab);

      await tab.evaluate(`window.elevenLabs.line = "kommt nicht zustande"`);
      await answerAtOnce(tab);
      await waitForText(tab, WORDS.en.unreachable);
      await hangUpAtOnce(tab);
      await waitUntilRinging(tab);

      await callLater(tab);
      await answerAtOnce(tab);
      await waitUntilCalling(tab);
      await hangUpAtOnce(tab);
      await hermes(tab, "refuse()");
      await waitUntilRinging(tab);

      await tab.evaluate(`window.elevenLabs.line = "steht sofort"`);
      await talk(tab, CALLS_PER_DAY);
      await assertEnoughForToday(tab);
    }));
}

function storageAndSizeTests({ inTab, tools, layout }) {
  const { ask, waitForState, waitForText, answerAtOnce, hangUpAtOnce, waitUntilRinging } = tools;
  const { goTo, talk, assertEnoughForToday } = dayTools(tools);

  for (const [what, storage] of Object.entries({ "Sperrt der Browser den lokalen Speicher": STORAGE_BLOCKED, "Nimmt der lokale Speicher nichts mehr an": STORAGE_REFUSES })) {
    test(`${what}, kann man trotzdem sprechen und danach noch einmal annehmen`, () =>
      inTab({ beforeScripts: [storage, ELEVENLABS] }, async (tab) => {
        await answerAtOnce(tab);
        await waitForState(tab, "listening");
        await hangUpAtOnce(tab);
        await waitUntilRinging(tab);
        await answerAtOnce(tab);
        await waitForState(tab, "listening");
      }));
  }

  for (const size of layout.sizes) {
    test(`${size.width}×${size.height}: Der Satz, dass für heute Schluss ist, ist auf Englisch und Deutsch ohne Scrollen vollständig zu sehen und groß genug, ebenso „Hang up“`, () =>
      inTab({ ...WITH_SKIPPABLE_TIME, ...size, reducedMotion: true }, async (tab) => {
        await goTo(tab, MORNING);
        await talk(tab, CALLS_PER_DAY);
        await assertEnoughForToday(tab);
        for (const lang of ["en", "de"]) {
          await chooseLanguage(tab, lang);
          await waitForText(tab, WORDS[lang].enough);
          await tab.settle();
          const { noCall, enough } = WORDS[lang];
          assert.deepEqual(await ask(tab, `problemsOnPhone(${JSON.stringify([noCall, enough])}, "${lang}")`), [], `${size.width}×${size.height}, ${lang}`);
        }
      }));
  }
}

export function conversationBench(layout) {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-gespraech-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  const tools = callTools(layout.scope, { phoneInWindow: layout.phoneInWindow, functions: FUNCTIONS });

  async function inTab(options, visit) {
    const tab = await browser.openTab({ ...layout.window, beforeScripts: [ELEVENLABS], answer: withReplacedLibrary(site.distDir), ...options });
    try {
      await tools.openRingingPhone(tab);
      await visit(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    } finally {
      await tab.close();
    }
  }

  return { inTab, tools, layout, site: () => site };
}

export function conversationTests(layout) {
  const kit = conversationBench(layout);
  beforeAnsweringTests(kit);
  talkTests(kit);
  textTests(kit);
  hangUpTests(kit);
  endTests(kit);
  libraryTests(kit);
  return kit;
}

export function obstacleAndLimitTests(layout) {
  const kit = conversationBench(layout);
  obstacleTests(kit);
  dailyLimitTests(kit);
  storageAndSizeTests(kit);
}
