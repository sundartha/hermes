import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { builtSite, GATEWAY_URL as APP, removeBuild } from "./gebaute-seite.js";
import { assertClockRan, callTools, saysOnPhone, textPartsOfPhone, WORDS } from "./gespraech-im-browser.js";
import { assertClean, FAST_ANIMATIONS, findChrome, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { PHONE_UNDER_TEST, phoneOnStart } from "./startbildschirm-im-browser.js";
import { chooseLanguage, DESKTOP_VERSION, HALF } from "./startseite-im-browser.js";
import { SKIPPABLE_TIME } from "./zeit-ueberspringen.js";

const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const CHROME = findChrome();
export const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

export const PHONE_NODE = `document.querySelector(${JSON.stringify(PHONE_UNDER_TEST)})`;
const LONGER_THAN_THE_CALL_S = 60;
const WHEEL_PX = 200;
const SPEAKERS = Object.freeze({ en: { hermes: "Hermes", tavern: "Tavern" }, de: { hermes: "Hermes", tavern: "Taverne" } });
const TURNS = Object.freeze(["hermes", "hermes", "tavern", "hermes", "tavern", "hermes", "tavern", "hermes"]);

const NO_MICROPHONE = `window.microphoneQuestions = 0;
MediaDevices.prototype.getUserMedia = async () => { window.microphoneQuestions += 1; throw new DOMException("Kein Mikrofon", "NotAllowedError"); };`;

const LISTEN_INSTEAD_OF_PLAYING = `window.heard = [];
HTMLMediaElement.prototype.play = function play() { window.heard.push({ clip: new URL(this.src).pathname, audible: !this.muted }); return Promise.resolve(); };
HTMLMediaElement.prototype.pause = function pause() { window.heard.push({ silence: true }); };`;
const clipsOf = (lang) => TURNS.map((turn, index) => `/assets/beispielanruf/${lang}-${index + 1}.mp3`);
const AUDIBLE_CLIPS = "window.heard.filter((sound) => sound.audible).map((sound) => sound.clip)";

export const HANDY = Object.freeze({
  scope: '[data-fassung="desktop"] [data-anker="top"]',
  window: { width: 390, height: 664, touch: true },
  phoneInWindow: "nearest",
  languages: ["en"],
  sizes: [{ width: 430, height: 740 }, { width: 390, height: 664 }, { width: 375, height: 553 }, { width: 320, height: 568 }],
});
export const DESKTOP = Object.freeze({
  scope: DESKTOP_VERSION,
  window: { width: 1280, height: 800 },
  phoneInWindow: "center",
  languages: ["en", "de"],
  sizes: [{ width: 844, height: 390 }, { width: 768, height: 1024 }, { width: 1024, height: 768 }, { width: 1280, height: 800 }, { width: 1366, height: 650 }, { width: 1920, height: 1080 }],
});

function sentencesOnPhone(lang) {
  return WORDS[lang].sentences.filter((sentence) => saysOnPhone(sentence));
}

function paleTexts() {
  const invisible = (element) => getComputedStyle(element).color.replace(/\s/g, "").endsWith(",0)");
  return textPartsOfPhone().filter((element) => element.children.length === 0 && shownText(element) && invisible(element)).map(shownText);
}

function watchSentences(lang) {
  window.sentencesSeen = [];
  const { sentences, result } = WORDS[lang];
  const look = () => {
    for (const sentence of [...sentences, result]) {
      if (saysOnPhone(sentence) && !window.sentencesSeen.includes(sentence)) window.sentencesSeen.push(sentence);
    }
  };
  new MutationObserver(look).observe(phoneOnStart(), { attributes: true, childList: true, subtree: true });
}

const FUNCTIONS = [sentencesOnPhone, paleTexts, watchSentences];

function contentTests({ inTab, tools, layout }) {
  const { ask, waitForCall, waitForText, answerAtOnce, playUntil, waitUntilRinging } = tools;

  for (const lang of layout.languages) {
    test(`„${lang}“: Nach dem Annehmen steht da, dass es ein Beispielanruf ist. Hermes sagt zuerst, dass er eine KI ist, dann reden Hermes und die Taverne abwechselnd, und man hört jeden Satz. Am Ende meldet der Assistent das Ergebnis`, () =>
      inTab({}, async (tab) => {
        const { sentences, result, ended } = WORDS[lang];
        await chooseLanguage(tab, lang);
        await waitUntilRinging(tab, lang);
        await ask(tab, `watchSentences("${lang}")`);
        await answerAtOnce(tab, lang);
        await waitForCall(tab, lang);
        const speakers = [];
        for (const sentence of sentences) {
          await playUntil(tab, sentence);
          const spoken = (await tab.readAloud(PHONE_NODE)).filter(({ role }) => role === "StaticText").map(({ name }) => name.replace(/\s+/g, " ").trim());
          speakers.push(spoken[spoken.indexOf(sentence) - 1]);
        }
        assert.deepEqual(speakers, TURNS.map((turn) => SPEAKERS[lang][turn]), "Ein Vorleseprogramm erfährt nicht, wer den Satz sagt");
        await playUntil(tab, result);
        await waitForText(tab, ended);
        assert.deepEqual(await tab.evaluate("window.sentencesSeen"), [...sentences, result], "Die Sätze erscheinen nicht in dieser Reihenfolge");
        assert.equal(await ask(tab, "assistantOnPhone()"), "Claude", "Das Ergebnis meldet nicht der Assistent, der anruft");
        assert.deepEqual(await ask(tab, "paleTexts()"), [], "Nach dem Anruf steht noch Text blass oder unsichtbar da");
        assert.deepEqual(await tab.evaluate(AUDIBLE_CLIPS), clipsOf(lang), "Man hört nicht zu jedem Satz die Aufnahme in der Sprache der Seite");
        const missing = await tab.evaluate(`Promise.all(${JSON.stringify(clipsOf(lang))}.map(async (clip) => ((await fetch(clip)).ok ? null : clip))).then((clips) => clips.filter(Boolean))`);
        assert.deepEqual(missing, [], "Aufnahmen fehlen auf der Seite");
      }));
  }
}

export function sameOnEveryDeviceTests({ inTab, tools }) {
  const { ask, waitForCall, waitForText, answerAtOnce, hangUpAtOnce, playUntil, waitUntilRinging } = tools;

  test("Der Beispielanruf fragt nie nach dem Mikrofon, schickt nichts an andere Server und hält die Inhaltsrichtlinie ein. Die Uhr läuft ab 0:00", () =>
    inTab({}, async (tab) => {
      await ask(tab, "watchClock()");
      await answerAtOnce(tab);
      await waitForCall(tab);
      await tab.until("Die Uhr zeigt die zweite Sekunde", "window.clockSeen.at(-1)?.seconds >= 2");
      assertClockRan(await tab.evaluate("window.clockSeen"));
      await playUntil(tab, WORDS.en.result);
      assert.equal(await tab.evaluate("window.microphoneQuestions"), 0, "Die Seite fragt nach dem Mikrofon");
      await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
    }));

  test("Stellt man den Ton ab, laufen die Sätze stumm weiter. Stellt man ihn wieder an, hört man den nächsten Satz", () =>
    inTab({}, async (tab) => {
      const [first, second, third, fourth] = WORDS.en.sentences;
      const [firstClip, , , fourthClip] = clipsOf("en");
      const pressSound = () => ask(tab, `phoneButton(${JSON.stringify(WORDS.en.sound)}).click()`);
      const soundIsOn = () => ask(tab, `phoneButton(${JSON.stringify(WORDS.en.sound)}).getAttribute("aria-pressed")`);
      await answerAtOnce(tab);
      await waitForCall(tab);
      await waitForText(tab, first);
      assert.equal(await soundIsOn(), "true", "Der Ton ist nach dem Annehmen nicht an");
      await pressSound();
      assert.equal(await soundIsOn(), "false", "Die Taste zeigt nicht, dass der Ton aus ist");
      await playUntil(tab, second);
      await playUntil(tab, third);
      assert.deepEqual(await tab.evaluate(AUDIBLE_CLIPS), [firstClip], "Trotz abgestelltem Ton hört man weitere Sätze");
      await pressSound();
      await playUntil(tab, fourth);
      const heard = await tab.evaluate(AUDIBLE_CLIPS);
      assert.ok(heard.includes(fourthClip), `Nach dem Anstellen hört man den nächsten Satz ${fourthClip} nicht, nur ${heard.join(", ")}`);
    }));

  test("Wechselt man mitten im Anruf die Sprache, stehen die Sätze am Telefon sofort in der neuen da, und der Anruf läuft in ihr hörbar weiter", () =>
    inTab({}, async (tab) => {
      await answerAtOnce(tab);
      await playUntil(tab, WORDS.en.sentences[1]);
      await chooseLanguage(tab, "de");
      await waitForCall(tab, "de");
      await waitForText(tab, WORDS.de.sentences[1]);
      assert.deepEqual(await ask(tab, `sentencesOnPhone("en").filter((sentence) => !WORDS.de.sentences.includes(sentence))`), [], "Am Telefon stehen noch englische Sätze");
      await playUntil(tab, WORDS.de.result);
      assert.equal((await tab.evaluate(AUDIBLE_CLIPS)).at(-1), clipsOf("de").at(-1), "Nach dem Wechsel hört man nicht die deutsche Aufnahme");
    }));

  test("Steht das Ergebnis da, klingelt es nach „Hang up“ sofort wieder, und der nächste Anruf bleibt von der Wartezeit des alten unberührt", () =>
    inTab({}, async (tab) => {
      await answerAtOnce(tab);
      await playUntil(tab, WORDS.en.result);
      await hangUpAtOnce(tab);
      await waitUntilRinging(tab);
      await answerAtOnce(tab);
      await waitForCall(tab);
      await playUntil(tab, WORDS.en.sentences[2]);
      assert.ok(await ask(tab, `isInCall("en")`), "Die Wartezeit des alten Anrufs beendet den neuen");
    }));

  test("Dreht man über den Sätzen am Mausrad, scrollt die Seite", () =>
    inTab({ touch: false }, async (tab) => {
      await answerAtOnce(tab);
      await playUntil(tab, WORDS.en.sentences[4]);
      const spot = await tab.evaluate(`(({ left, top, width, height }) => ({ left: left + width / ${HALF}, top: top + height / ${HALF} }))(${PHONE_NODE}.getBoundingClientRect())`);
      const start = await tab.evaluate("scrollY");
      await tab.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", "x": spot.left, "y": spot.top, deltaX: 0, deltaY: WHEEL_PX });
      await tab.until("Die Seite ist weitergescrollt", `scrollY > ${start}`);
    }));
}

function endTests({ inTab, tools }) {
  const { ask, waitForCall, waitForText, answerAtOnce, hangUpAtOnce, playUntil, waitUntilRinging } = tools;

  test("Legt man mittendrin auf, ist es still, kurz steht „Call ended“ da, und es klingelt wieder. Vom alten Anruf kommt nichts mehr, und der nächste beginnt von vorn", () =>
    inTab({}, async (tab) => {
      await answerAtOnce(tab);
      await playUntil(tab, WORDS.en.sentences[2]);
      await hangUpAtOnce(tab);
      await waitForText(tab, WORDS.en.ended);
      assert.equal((await tab.evaluate("window.heard")).at(-1).silence, true, "Nach dem Auflegen spricht noch jemand");
      await waitUntilRinging(tab);
      await ask(tab, `watchSentences("en")`);
      await tab.evaluate(`window.skipSeconds(${LONGER_THAN_THE_CALL_S})`);
      await tab.settle();
      assert.deepEqual(await tab.evaluate("window.sentencesSeen"), [], "Der aufgelegte Anruf läuft weiter");
      await waitUntilRinging(tab);
      await answerAtOnce(tab);
      await waitForText(tab, WORDS.en.sentences[0]);
      assert.deepEqual(await ask(tab, `sentencesOnPhone("en")`), [WORDS.en.sentences[0]], "Im neuen Anruf stehen noch Sätze aus dem alten");
    }));

  test("Scrollt man das Telefon ganz aus dem Fenster, endet der Anruf. Kommt man zurück, klingelt es, und man kann wieder annehmen", () =>
    inTab({}, async (tab) => {
      await answerAtOnce(tab);
      await waitForCall(tab);
      await tab.evaluate(`scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })`);
      await tab.settle();
      await tab.evaluate(`${PHONE_NODE}.scrollIntoView({ block: "center", behavior: "instant" })`);
      await waitUntilRinging(tab);
      await answerAtOnce(tab);
      await waitForCall(tab);
    }));
}

function readableTests({ inTab, tools, layout }) {
  const { ask, waitForCall, answerAtOnce, hangUpAtOnce, playUntil, waitUntilRinging } = tools;

  for (const size of layout.sizes) {
    test(`${size.width}×${size.height}: Alle Sätze, die gerade am Telefon stehen, das Ergebnis, „Example call“ und „Hang up“ sind auf Englisch und Deutsch vollständig zu sehen und groß genug`, () =>
      inTab({ ...size, reducedMotion: true }, async (tab) => {
        for (const lang of ["en", "de"]) {
          const { sentences, result, example, ended } = WORDS[lang];
          await chooseLanguage(tab, lang);
          await waitUntilRinging(tab, lang);
          await answerAtOnce(tab, lang);
          await waitForCall(tab, lang);
          for (const sentence of [...sentences, result]) {
            await playUntil(tab, sentence);
            const shown = [example, ...(await ask(tab, `sentencesOnPhone("${lang}")`)), ...(sentence === result ? [ended, result] : [])];
            assert.ok(shown.includes(sentence), `${size.width}×${size.height}, ${lang}: „${sentence}“ steht nicht da`);
            assert.deepEqual(await ask(tab, `problemsOnPhone(${JSON.stringify(shown)}, "${lang}")`), [], `${size.width}×${size.height}, ${lang}, bei „${sentence}“`);
          }
          await hangUpAtOnce(tab, lang);
        }
      }));
  }
}

export function exampleCallTests(layout) {
  let site;
  let server;
  let browser;

  before(async () => {
    site = builtSite();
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
    const tab = await browser.openTab({ ...layout.window, ...FAST_ANIMATIONS, beforeScripts: [SKIPPABLE_TIME, NO_MICROPHONE, LISTEN_INSTEAD_OF_PLAYING], ...options });
    try {
      await tools.openRingingPhone(tab);
      await visit(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    } finally {
      await tab.close();
    }
  }

  const kit = { inTab, tools, layout };
  contentTests(kit);
  endTests(kit);
  readableTests(kit);
  return kit;
}
