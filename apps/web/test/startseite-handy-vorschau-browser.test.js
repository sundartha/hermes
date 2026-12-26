import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, clickByText, findChrome, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { ASSISTANT_OF_LOGO, assistantInHeadline, PHONE_UNDER_TEST, phoneOnStart } from "./startbildschirm-im-browser.js";
import { HALF, inPage, inScope, isClipped, isCovered, isInWindow, scrollToSection } from "./startseite-im-browser.js";
import {
  ALL_SENTENCES, assertClockRan, buttonNames, CLOSE_PX, FINGER, isPreviewShown, isRinging, phoneButton,
  PREVIEW_FUNCTIONS, previewTools, RECORD_MICROPHONE, saysOnPhone, textPartsOfPhone, WORDS,
} from "./vorschau-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 664 });
const SIZES = [{ width: 430, height: 740 }, PHONE, { width: 375, height: 553 }, { width: 320, height: 568 }];

const FULL_WAY = 1;
const TOO_SHORT = 0.3;
const MIN_FONT_PX = 9;
const [FIRST, SECOND, THIRD, FOURTH, LAST_SENTENCE] = ALL_SENTENCES;
const IN_ORDER = Object.values(ASSISTANT_OF_LOGO);
const START = '[data-fassung="handy"] [data-anker="top"]';
const PHONE_NODE = `document.querySelector(${JSON.stringify(PHONE_UNDER_TEST)})`;

function stageOnPhone() {
  if (saysOnPhone(WORDS.en.ended)) return "beendet";
  if (isPreviewShown("en")) return "Vorschau";
  if (!isRinging("en")) return null;
  const caller = assistantInHeadline();
  return caller && `${caller} ruft an`;
}

function watchStages() {
  window.stagesSeen = [];
  window.callersInPreview = [];
  const look = () => {
    const stage = stageOnPhone();
    if (stage && stage !== window.stagesSeen.at(-1)) window.stagesSeen.push(stage);
    const caller = assistantInHeadline();
    if (stage === "Vorschau" && caller && !window.callersInPreview.includes(caller)) window.callersInPreview.push(caller);
    requestAnimationFrame(look);
  };
  look();
}

function spokenPartOf(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.data;
  if (node.nodeType !== Node.ELEMENT_NODE || node.getAttribute("aria-hidden") === "true") return "";
  return [...node.childNodes].map(spokenPartOf).join("");
}

function watchAnnouncements() {
  window.announced = [];
  const regions = document.querySelectorAll('[aria-live="polite"], [aria-live="assertive"], [role="status"], [role="alert"], [role="log"]');
  for (const region of regions) {
    if (!phoneOnStart().contains(region)) continue;
    const announce = () => {
      const text = spokenPartOf(region).replace(/\s+/g, " ").trim();
      if (text) window.announced.push(text);
    };
    new MutationObserver(announce).observe(region, { childList: true, characterData: true, subtree: true });
  }
}

function centerOfSlideText() {
  const text = textPartsOfPhone().findLast((element) => shownText(element) === WORDS.en.slide);
  const box = text.getBoundingClientRect();
  return { left: box.left + box.width / HALF, top: box.top + box.height / HALF };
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

function problemsOf(element, { text = true } = {}) {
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

function problemsInCall(lang, index) {
  const { state, hangUp, sentences } = WORDS[lang];
  const wideEnoughToRead = 30;
  const parts = textPartsOfPhone().filter((element) => element.getBoundingClientRect().width > wideEnoughToRead || !element.children.length);
  const readable = parts.filter((element) => element.getBoundingClientRect().height > 1);
  const saying = (matches) => readable.findLast((element) => matches(shownText(element)));
  const seen = {
    Überschrift: problemsOf(inScope("h1")[0]),
    Zeit: problemsOf(saying((text) => /^\d+:\d\d$/.test(text) && text !== "9:41")),
    Stand: problemsOf(saying((text) => text.toLowerCase() === state.toLowerCase())),
    Satz: problemsOf(saying((text) => text.includes(sentences[index]))),
    Auflegen: problemsOf(phoneButton(hangUp), { text: false }),
  };
  return Object.entries(seen).flatMap(([part, problems]) => problems.map((problem) => `${part} ${problem}`));
}

const FUNCTIONS = [
  ...PREVIEW_FUNCTIONS, `const MIN_FONT_PX = ${MIN_FONT_PX};`, isInWindow, stageOnPhone, watchStages, spokenPartOf, watchAnnouncements,
  centerOfSlideText, drawnScale, problemsOf, problemsInCall,
];
const { ask, waitUntilRinging, waitForPreview, waitForSentence, openRingingPhone, pullKnob, waitForFocus } = previewTools(START, { phoneInWindow: "nearest" });

function onStart(call) {
  return inPage(call, { scope: START, functions: FUNCTIONS });
}

function askHere(tab, call) {
  return tab.evaluate(onStart(call));
}

function withoutQuotes(text) {
  return text.replace(/[“”]/g, "").trim();
}

async function tap(tab, spot) {
  await FINGER.press(tab, spot);
  await FINGER.release(tab, spot);
}

async function switchLanguage(tab, lang) {
  assert.ok(await tab.evaluate(clickByText("footer button", lang.toUpperCase())), `Im Fuß fehlt der Knopf „${lang.toUpperCase()}“`);
}

async function hangUp(tab) {
  await tap(tab, await ask(tab, `centerOfButton(${JSON.stringify(WORDS.en.hangUp)})`));
}

async function answerAtOnce(tab, lang = "en") {
  await ask(tab, `phoneButton(${JSON.stringify(WORDS[lang].answer)}).click()`);
}

async function waitForNextCall(tab) {
  await tab.until("Nach „Call ended“ klingelt das Handy wieder", `window.stagesSeen.includes("beendet") && window.stagesSeen.at(-1).endsWith("ruft an")`);
}

async function assertNextAssistantCalls(tab) {
  const [caller, ...others] = await tab.evaluate("window.callersInPreview");
  assert.deepEqual(others, [], "Der Assistent in der Überschrift wechselt mitten im Gespräch");
  const next = IN_ORDER[(IN_ORDER.indexOf(caller) + 1) % IN_ORDER.length];
  assert.deepEqual(await tab.evaluate("window.stagesSeen"), ["Vorschau", "beendet", `${next} ruft an`], `Nach dem Gespräch mit ${caller} folgt nicht „Call ended“ und dann der Anruf von ${next}`);
}

function answerTests(onPhone) {
  test("Zieht man den Knopf mit dem Finger nach rechts, läuft die Zeit ab 0:00, „Preview without sound“ steht da, und die fünf Sätze erscheinen nacheinander. Danach steht kurz „Call ended“ da, und der nächste Assistent ruft an. Die Seite fragt weder nach dem Mikrofon noch einen fremden Server", () =>
    onPhone({ beforeScripts: [RECORD_MICROPHONE] }, async (tab) => {
      await ask(tab, `watchPreview("en")`);
      const pull = await pullKnob(tab, FINGER, FULL_WAY);
      await pull.release();
      await waitForPreview(tab);
      await askHere(tab, "watchStages()");
      for (const index of ALL_SENTENCES) await waitForSentence(tab, index);
      await waitForNextCall(tab);

      const { sentences, clock } = await tab.evaluate("window.previewSeen");
      assert.deepEqual(sentences, ALL_SENTENCES, "Die Sätze erscheinen nicht einmal und der Reihe nach");
      assertClockRan(clock);
      await assertNextAssistantCalls(tab);
      assert.deepEqual(await tab.evaluate("window.microphoneAsked"), [], "Die Seite fragt nach dem Mikrofon");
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
      assert.ok(await ask(tab, `Boolean(phoneButton(${JSON.stringify(WORDS.en.answer)})) && !isPreviewShown("en")`), "Der Anruf ist angenommen, obwohl der Knopf nicht am Ende war");
    }));

  const spots = {
    "den grünen Hörer": (tab) => ask(tab, "placeOfKnob()"),
    "„Slide to answer“": (tab) => askHere(tab, "centerOfSlideText()"),
  };
  for (const [name, find] of Object.entries(spots)) {
    test(`Tippt man ${name} nur an, beginnt die Vorschau auch`, () =>
      onPhone({}, async (tab) => {
        await ask(tab, "knobAtRest()");
        await tap(tab, await find(tab));
        await waitForPreview(tab);
        await waitForSentence(tab, FIRST);
      }));
  }

  test("Legt man auf, steht kurz „Call ended“ da, der nächste Assistent ruft an, und dessen Anruf beginnt wieder bei 0:00 mit dem ersten Satz", () =>
    onPhone({}, async (tab) => {
      await answerAtOnce(tab);
      await waitForPreview(tab);
      await askHere(tab, "watchStages()");
      await waitForSentence(tab, SECOND);
      await hangUp(tab);
      await waitForNextCall(tab);
      await assertNextAssistantCalls(tab);

      await ask(tab, `watchPreview("en")`);
      const again = await pullKnob(tab, FINGER, FULL_WAY);
      await again.release();
      await tab.until("Im zweiten Anruf erscheint der zweite Satz", `window.previewSeen.sentences.includes(${SECOND})`);
      const { sentences, clock } = await tab.evaluate("window.previewSeen");
      assert.deepEqual(sentences, [FIRST, SECOND], "Der zweite Anruf beginnt nicht mit dem ersten Satz");
      assertClockRan(clock);
    }));

  test("Scrollt man während der Vorschau zu den Tarifen und kommt nach ihrem Ende zurück, klingelt das Handy, und man kann wieder annehmen", () =>
    onPhone({}, async (tab) => {
      await answerAtOnce(tab);
      await waitForPreview(tab);
      await askHere(tab, "watchStages()");
      await scrollToSection(tab, "preise");
      await waitForSentence(tab, LAST_SENTENCE);
      await tab.until("Die Vorschau ist zu Ende", `window.stagesSeen.includes("beendet")`);
      await scrollToSection(tab, "top");
      await waitUntilRinging(tab);
      await answerAtOnce(tab);
      await waitForPreview(tab);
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

        await waitForPreview(tab);
        await waitForFocus(tab, WORDS.en.hangUp);
        await tab.settle();
        assert.deepEqual(buttonNames(await tab.readAloud(PHONE_NODE)), [WORDS.en.hangUp], "Vorgelesene Knöpfe im Gespräch");
        if (key) {
          const { focused, resting } = await ask(tab, "looksOfFocusedButton()");
          assert.notEqual(focused, resting, "„Hang up“ zeigt den Fokus nicht");
        }

        await tab.press("Enter");
        await waitUntilRinging(tab);
        await waitForFocus(tab, WORDS.en.answer);
      }));
  }

  test("Ein Vorleseprogramm sagt jeden der fünf Sätze einmal und als Ganzes an, nicht Wort für Wort, und liest ihn auch beim Durchgehen als einen Satz", () =>
    onPhone({}, async (tab) => {
      await askHere(tab, "watchAnnouncements()");
      await askHere(tab, "watchStages()");
      await answerAtOnce(tab);
      await waitForSentence(tab, SECOND);
      const wanted = WORDS.en.sentences[SECOND];
      const texts = (await tab.readAloud(PHONE_NODE)).filter(({ role }) => role === "StaticText");
      const spoken = texts.map(({ name }) => withoutQuotes(name));
      assert.deepEqual(spoken.filter((text) => text && wanted.includes(text)), [wanted], "Der Satz besteht für Vorleseprogramme nicht aus genau einem Stück");

      await waitForSentence(tab, LAST_SENTENCE);
      await waitForNextCall(tab);
      const announced = await tab.evaluate("window.announced");
      const sentences = announced.map(withoutQuotes).filter((text) => ![WORDS.en.state, WORDS.en.ended].includes(text));
      assert.deepEqual(sentences, WORDS.en.sentences, "Angesagt werden nicht genau die fünf ganzen Sätze, jeder einmal");
    }));

  test("Mit „weniger Bewegung“ läuft dieselbe Vorschau ohne Animation. Danach steht „Call ended“ da, und es klingelt weiter Claude", () =>
    onPhone({ reducedMotion: true }, async (tab) => {
      await ask(tab, `watchPreview("en")`);
      await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
      await tab.press("Enter");
      await waitForPreview(tab);
      await askHere(tab, "watchStages()");
      await waitForSentence(tab, LAST_SENTENCE);
      await waitForNextCall(tab);
      const { sentences, clock } = await tab.evaluate("window.previewSeen");
      assert.deepEqual(sentences, ALL_SENTENCES, "Die Sätze erscheinen nicht einmal und der Reihe nach");
      assertClockRan(clock);
      assert.deepEqual(await tab.evaluate("window.stagesSeen"), ["Vorschau", "beendet", "Claude ruft an"], "Nach der Vorschau klingelt nicht wieder Claude");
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
        await waitForPreview(tab);
        await askHere(tab, "watchStages()");
        await hangUp(tab);
        await waitForNextCall(tab);
        await answerAtOnce(tab);
        await waitForPreview(tab);
      }));
  }

  test("Schaltet man „weniger Bewegung“ während des Besuchs ein, wenn das Handy nach dem Auflegen gerade dunkel ist, klingelt es trotzdem wieder, und man kann noch einmal annehmen", () =>
    onPhone({}, async (tab) => {
      await answerAtOnce(tab);
      await waitForPreview(tab);
      await askHere(tab, "watchStages()");
      await hangUp(tab);
      await tab.until("„Call ended“ ist wieder weg", onStart(`window.stagesSeen.includes("beendet") && stageOnPhone() !== "beendet"`));
      await preferMotion(tab, "reduce");
      await waitForNextCall(tab);
      await answerAtOnce(tab);
      await waitForPreview(tab);
    }));
}

function languageTests(onPhone) {
  test("Wechselt man mitten im Gespräch die Sprache, stehen Stand, laufender Satz und „Auflegen“ sofort in der neuen Sprache da, die folgenden Sätze und das klingelnde Handy danach auch", () =>
    onPhone({}, async (tab) => {
      await answerAtOnce(tab);
      await waitForPreview(tab);
      let from = "en";
      for (const [index, to] of [[SECOND, "de"], [THIRD, "en"], [FOURTH, "de"]]) {
        const text = await ask(tab, `switchLanguageDuring(${index}, { from: "${from}", to: "${to}" })`);
        assert.ok(text, `„${WORDS[from].sentences[index]}“ ist nicht erschienen`);
        const has = (wording) => text.includes(wording.toLowerCase());
        const wanted = [WORDS[to].state, WORDS[to].sentences[index]];
        assert.deepEqual(wanted.filter((wording) => !has(wording)), [], `Fehlt nach dem Umschalten auf „${to}“ auf dem Handy: ${text}`);
        assert.deepEqual([WORDS[from].state, ...WORDS[from].sentences].filter(has), [], `Nach dem Umschalten auf „${to}“ steht noch Text der anderen Sprache da`);
        assert.deepEqual(buttonNames(await tab.readAloud(PHONE_NODE)), [WORDS[to].hangUp], `Der Knopf zum Auflegen heißt nach dem Umschalten auf „${to}“ falsch`);
        from = to;
      }
      await waitForSentence(tab, LAST_SENTENCE, "de");
      await waitUntilRinging(tab, "de");
    }));
}

function readableTests(onPhone) {
  for (const size of SIZES) {
    test(`${size.width}×${size.height}: Im Gespräch sind Überschrift, Zeit, Stand, jeder der fünf Sätze und „Hang up“ auf Englisch und Deutsch ohne Scrollen vollständig zu sehen und groß genug`, () =>
      onPhone({ ...size, reducedMotion: true }, async (tab) => {
        await answerAtOnce(tab);
        let from = "en";
        for (const index of ALL_SENTENCES) {
          const to = from === "en" ? "de" : "en";
          await waitForSentence(tab, index, from);
          for (const lang of [from, to]) {
            if (lang === to) await switchLanguage(tab, to);
            await waitForSentence(tab, index, lang);
            assert.deepEqual(await askHere(tab, `problemsInCall("${lang}", ${index})`), [], `${size.width}×${size.height}, ${lang}, „${WORDS[lang].sentences[index]}“`);
          }
          from = to;
        }
        await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
      }));
  }
}

describe("Startseite /neu/ auf dem Handy: Annehmen, stumme Vorschau, Auflegen", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-handy-vorschau-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onPhone(options, check) {
    const tab = await browser.openTab({ touch: true, ...PHONE, ...options });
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
  languageTests(onPhone);
  readableTests(onPhone);
});
