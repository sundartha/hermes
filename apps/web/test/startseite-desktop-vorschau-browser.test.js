import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, clickByText, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { PHONE_UNDER_TEST } from "./startbildschirm-im-browser.js";
import { assertReadable, DESKTOP_VERSION, inPage } from "./startseite-im-browser.js";
import { ALL_SENTENCES, assertClockRan, buttonNames, CLOSE_PX, FINGER, MOUSE, PREVIEW_FUNCTIONS, previewTools, RECORD_MICROPHONE, WORDS } from "./vorschau-im-browser.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const TABLET = Object.freeze({ width: 768, height: 1024 });
const SIZES = [TABLET, { width: 1024, height: 768 }, LAPTOP, { width: 1366, height: 650 }, { width: 1920, height: 1080 }];

const FULL_WAY = 1;
const TOO_SHORT = 0.3;
const LONGER_THAN_ONE_CHANGE_MS = 5000;

const [, SECOND, THIRD, FOURTH, LAST_SENTENCE] = ALL_SENTENCES;
const BEHIND_THE_CALL = ["9:41", "via Hermes", "über Hermes"];

const { onStart, ask, waitUntilRinging, waitForPreview, waitForSentence, openRingingPhone, pullKnob, waitForFocus } = previewTools(DESKTOP_VERSION);

function pullTests(inTab) {
  test("Zieht man den Knopf mit der Maus nach rechts, läuft die Zeit ab 0:00, „Preview without sound“ steht da, und die fünf Sätze erscheinen nacheinander. So lange ruft derselbe Assistent an, danach klingelt der nächste. Nach dem Mikrofon fragt die Seite nie", () =>
    inTab({ ...LAPTOP, beforeScripts: [RECORD_MICROPHONE] }, async (tab) => {
      await openRingingPhone(tab);
      await ask(tab, `watchPreview("en")`);
      const pull = await pullKnob(tab, MOUSE, FULL_WAY);
      await pull.release();
      await waitForPreview(tab);
      await tab.until("Überschrift und Telefon nennen denselben Assistenten", onStart("callerIsSteady()"));
      await ask(tab, "watchAssistants()");
      for (const index of ALL_SENTENCES) await waitForSentence(tab, index);
      assert.equal((await tab.evaluate("window.callsSeen")).length, 1, "Der Assistent wechselt mitten im Gespräch");

      await waitUntilRinging(tab);
      const { sentences, clock } = await tab.evaluate("window.previewSeen");
      assert.deepEqual(sentences, ALL_SENTENCES, "Die Sätze erscheinen nicht einmal und der Reihe nach");
      assertClockRan(clock);
      await tab.until("Nach der Vorschau ruft der nächste Assistent an", "window.callsSeen.length > 1");
      assert.deepEqual(await tab.evaluate("window.microphoneAsked"), [], "Die Seite fragt nach dem Mikrofon");
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
      await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
    }));

  test("Der Knopf folgt der Maus. Solange man ihn hält, wechselt der Assistent nicht. Lässt man vor dem Ende los, springt der Knopf zurück, und das Telefon klingelt weiter", () =>
    inTab(LAPTOP, async (tab) => {
      await openRingingPhone(tab);
      const pull = await pullKnob(tab, MOUSE, TOO_SHORT);
      const moved = (await ask(tab, "placeOfKnob()")).left - pull.start.left;
      const pulled = pull.end.left - pull.start.left;
      assert.ok(Math.abs(moved - pulled) <= CLOSE_PX, `Die Maus zieht ${Math.round(pulled)} px weit, der Knopf folgt ${Math.round(moved)} px`);

      await tab.until("Überschrift und Telefon nennen denselben Assistenten", onStart("callerIsSteady()"));
      await ask(tab, "watchAssistants()");
      const heldSince = await tab.evaluate("performance.now()");
      await tab.until("Der Knopf ist länger gehalten, als ein Assistent sonst anruft", `performance.now() > ${heldSince + LONGER_THAN_ONE_CHANGE_MS}`);
      assert.equal((await tab.evaluate("window.callsSeen")).length, 1, "Der Assistent wechselt, während man den Knopf hält");

      await pull.release();
      await tab.until("Der Knopf steht wieder am Anfang", onStart(`Math.abs(placeOfKnob().left - ${pull.start.left}) <= ${CLOSE_PX}`));
      await tab.until("Nach dem Loslassen ruft der nächste Assistent an", "window.callsSeen.length > 1");
      assert.ok(await ask(tab, `Boolean(phoneButton(${JSON.stringify(WORDS.en.answer)})) && !isPreviewShown("en")`), "Der Anruf ist angenommen, obwohl der Knopf nicht am Ende war");
    }));

  test("Mit dem Finger auf dem Tablet (768×1024) geht Annehmen und Auflegen genauso, und der nächste Anruf beginnt wieder bei 0:00 mit dem ersten Satz", () =>
    inTab(TABLET, async (tab) => {
      await openRingingPhone(tab);
      const pull = await pullKnob(tab, FINGER, FULL_WAY);
      await pull.release();
      await waitForPreview(tab);
      await waitForSentence(tab, SECOND);
      const spot = await ask(tab, `centerOfButton(${JSON.stringify(WORDS.en.hangUp)})`);
      await FINGER.press(tab, spot);
      await FINGER.release(tab, spot);
      await waitUntilRinging(tab);

      await ask(tab, `watchPreview("en")`);
      const again = await pullKnob(tab, FINGER, FULL_WAY);
      await again.release();
      await tab.until("Im zweiten Anruf erscheint der zweite Satz", `window.previewSeen.sentences.includes(${SECOND})`);
      const { sentences, clock } = await tab.evaluate("window.previewSeen");
      assert.deepEqual(sentences, [0, SECOND], "Der zweite Anruf beginnt nicht mit dem ersten Satz");
      assertClockRan(clock);
    }));
}

function answeredTwiceTests(inTab) {
  async function answerByKeyWhilePulling(tab, share) {
    await openRingingPhone(tab);
    await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
    const pull = await pullKnob(tab, MOUSE, share);
    await tab.press("ArrowRight");
    await waitForPreview(tab);
    await pull.release();
  }

  test("Drückt man Pfeil rechts, während die Maus den Knopf am Ende hält, und lässt dann los, läuft nur ein Anruf: Nach dem Auflegen beginnt der nächste bei 0:00, ohne Uhr und Sätze des alten", () =>
    inTab(LAPTOP, async (tab) => {
      await answerByKeyWhilePulling(tab, FULL_WAY);
      await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.hangUp)}).click()`);
      await waitUntilRinging(tab);

      await ask(tab, `watchPreview("en")`);
      await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).click()`);
      await tab.until("Im nächsten Anruf erscheint der dritte Satz", `window.previewSeen.sentences.includes(${THIRD})`);
      const { sentences, clock } = await tab.evaluate("window.previewSeen");
      assert.deepEqual(sentences, [0, SECOND, THIRD], "Sätze des aufgelegten Anrufs laufen im nächsten weiter");
      assertClockRan(clock);
    }));

  test("Drückt man Pfeil rechts, während man den Knopf zieht, und lässt vor dem Ende los, läuft der Anruf weiter, und der Assistent wechselt nicht", () =>
    inTab(LAPTOP, async (tab) => {
      await answerByKeyWhilePulling(tab, TOO_SHORT);
      await tab.until("Überschrift und Telefon nennen denselben Assistenten", onStart("callerIsSteady()"));
      await ask(tab, "watchAssistants()");
      for (const index of [SECOND, THIRD, FOURTH]) await waitForSentence(tab, index);
      assert.equal((await tab.evaluate("window.callsSeen")).length, 1, "Der Assistent wechselt mitten im Gespräch");
    }));
}

const WAYS_TO_ANSWER = [
  { name: "Enter", key: "Enter" },
  { name: "Leertaste", key: "Space" },
  { name: "Pfeil rechts", key: "ArrowRight" },
  { name: "dem Klick eines Vorleseprogramms", click: "document.activeElement.click()" },
  { name: "dem Klick eines Vorleseprogramms in Chrome, der wie ein Mausklick ohne Bewegung ankommt (TalkBack)", click: "clickLikeTalkBackInChrome()" },
];
const REPEATS_WHILE_HELD = 4;

async function repeatWhileHeld(key) {
  for (let count = 0; count < REPEATS_WHILE_HELD; count += 1) await key.repeat();
}

function keyboardTests(inTab) {
  for (const { name, key, click } of WAYS_TO_ANSWER) {
    test(`Mit ${name} nimmt man den Anruf an. Der Fokus liegt dann auf „Hang up“, nach dem Auflegen wieder auf „Answer call“, und vorgelesen wird immer nur der Knopf, der gerade gilt`, () =>
      inTab(LAPTOP, async (tab) => {
        const phone = `document.querySelector(${JSON.stringify(PHONE_UNDER_TEST)})`;
        await openRingingPhone(tab);
        assert.deepEqual(buttonNames(await tab.readAloud(phone)), [WORDS.en.answer], "Vorgelesene Knöpfe am klingelnden Telefon");
        await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
        if (key) await tab.press(key);
        else await ask(tab, click);

        await waitForPreview(tab);
        await waitForFocus(tab, WORDS.en.hangUp);
        await waitForSentence(tab, 0);
        assert.deepEqual(buttonNames(await tab.readAloud(phone)), [WORDS.en.hangUp], "Vorgelesene Knöpfe im Gespräch");
        if (key) {
          const { focused, resting } = await ask(tab, "looksOfFocusedButton()");
          assert.notEqual(focused, resting, "„Hang up“ zeigt den Fokus nicht");
        }

        await tab.press("Enter");
        await waitUntilRinging(tab);
        assert.equal(await ask(tab, "nameOf(document.activeElement)"), WORDS.en.answer, "Nach dem Auflegen ist der Fokus verloren");
      }));
  }

  test("Zieht man auf dem Tablet (768×1024) mit dem Finger zu kurz, klingelt es weiter, und danach nimmt Enter den Anruf an", () =>
    inTab(TABLET, async (tab) => {
      await openRingingPhone(tab);
      const pull = await pullKnob(tab, FINGER, TOO_SHORT);
      await pull.release();
      await tab.until("Der Knopf steht wieder am Anfang", onStart(`Math.abs(placeOfKnob().left - ${pull.start.left}) <= ${CLOSE_PX}`));
      assert.ok(await ask(tab, `Boolean(phoneButton(${JSON.stringify(WORDS.en.answer)})) && !isPreviewShown("en")`), "Der Anruf ist angenommen, obwohl der Knopf nicht am Ende war");
      await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
      await tab.press("Enter");
      await waitForPreview(tab);
    }));

  test("Hält man Enter zu lange, zählt es nur einmal: Der angenommene Anruf läuft weiter, und nach dem Auflegen klingelt es weiter", () =>
    inTab(LAPTOP, async (tab) => {
      await openRingingPhone(tab);
      await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
      const answering = await tab.holdKey("Enter");
      await waitForFocus(tab, WORDS.en.hangUp);
      await repeatWhileHeld(answering);
      await answering.release();
      await tab.until("Der Anruf läuft trotz gehaltener Taste bis zum zweiten Satz weiter", onStart(`sentencesShown("en").includes(${SECOND})`));

      const hangingUp = await tab.holdKey("Enter");
      await waitForFocus(tab, WORDS.en.answer);
      await repeatWhileHeld(hangingUp);
      await hangingUp.release();
      assert.ok(await ask(tab, `Boolean(phoneButton(${JSON.stringify(WORDS.en.answer)})) && !isPreviewShown("en")`), "Die zum Auflegen gehaltene Taste hat den nächsten Anruf angenommen");
    }));

  test("Mit „weniger Bewegung“ läuft dieselbe Vorschau ohne Animation. Endet sie von selbst, liegt der Fokus wieder auf „Answer call“, und es klingelt weiter Claude", () =>
    inTab({ ...LAPTOP, reducedMotion: true }, async (tab) => {
      await openRingingPhone(tab);
      await ask(tab, `watchPreview("en")`);
      await ask(tab, "watchAssistants()");
      await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
      await tab.press("Enter");
      await waitForPreview(tab);
      for (const index of ALL_SENTENCES) await waitForSentence(tab, index);
      await waitUntilRinging(tab);
      const { sentences, clock } = await tab.evaluate("window.previewSeen");
      assert.deepEqual(sentences, ALL_SENTENCES, "Die Sätze erscheinen nicht einmal und der Reihe nach");
      assertClockRan(clock);
      assert.equal(await ask(tab, "nameOf(document.activeElement)"), WORDS.en.answer, "Nach dem Ende der Vorschau ist der Fokus verloren");
      assert.deepEqual(await tab.evaluate("window.callsSeen"), [{ headline: "Claude", phone: "Claude" }], "Trotz „weniger Bewegung“ wechselt der Assistent");
      assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ liefen Animationen");
    }));
}

function assertAllIn(lang, text) {
  const other = lang === "de" ? "en" : "de";
  const has = (wording) => text.includes(wording.toLowerCase());
  const { state, hangUp } = WORDS[lang];
  assert.deepEqual([state, hangUp].filter((wording) => !has(wording)), [], `Fehlt nach dem Umschalten auf „${lang}“ am Telefon: ${text}`);
  const stale = [WORDS[other].state, WORDS[other].hangUp, ...WORDS[other].sentences].filter(has);
  assert.deepEqual(stale, [], `Am Telefon steht nach dem Umschalten auf „${lang}“ noch Text der anderen Sprache`);
}

function languageTests(inTab) {
  test("Wechselt man mitten im Gespräch die Sprache, stehen Stand, laufender Satz und „Auflegen“ sofort in der neuen Sprache da, die folgenden Sätze und das klingelnde Telefon danach auch", () =>
    inTab(LAPTOP, async (tab) => {
      await openRingingPhone(tab);
      await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).click()`);
      await waitForPreview(tab);
      let from = "en";
      for (const [index, to] of [[SECOND, "de"], [THIRD, "en"], [FOURTH, "de"]]) {
        const text = await ask(tab, `switchLanguageDuring(${index}, { from: "${from}", to: "${to}" })`);
        const [before, sentence] = [WORDS[from].sentences[index], WORDS[to].sentences[index]];
        assert.ok(text, `„${before}“ ist nicht erschienen`);
        assertAllIn(to, text);
        assert.ok(text.includes(sentence.toLowerCase()), `Der laufende Satz wechselt nicht mit, am Telefon steht: ${text}`);
        from = to;
      }
      await waitForSentence(tab, LAST_SENTENCE, "de");
      await waitUntilRinging(tab, "de");
    }));
}

function readableTests(inTab) {
  for (const size of SIZES) {
    test(`${size.width}×${size.height}: im Gespräch sind Zeit, Stand, jeder der fünf Sätze und „Hang up“ auf Englisch und Deutsch vollständig lesbar`, () =>
      inTab({ ...size, reducedMotion: true }, async (tab) => {
        await openRingingPhone(tab);
        await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).click()`);
        let from = "en";
        for (const index of ALL_SENTENCES) {
          const to = from === "en" ? "de" : "en";
          await waitForSentence(tab, index, from);
          for (const lang of [from, to]) {
            if (lang === to) assert.ok(await tab.evaluate(clickByText("footer button", to.toUpperCase())), `Im Fuß fehlt der Knopf „${to.toUpperCase()}“`);
            await waitForSentence(tab, index, lang);
            const seen = await tab.evaluate(inPage("whatIsShown()", { scope: PHONE_UNDER_TEST, functions: PREVIEW_FUNCTIONS }));
            const texts = seen.texts.map((entry) => (BEHIND_THE_CALL.includes(entry.text) ? { ...entry, covered: false } : entry));
            assertReadable({ ...seen, texts }, `${size.width}×${size.height}, ${lang}, „${WORDS[lang].sentences[index]}“`);
          }
          from = to;
        }
      }));
  }
}

describe("Startseite /neu/ am Desktop: stumme Vorschau des Anrufs", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-desktop-vorschau-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function inTab(options, visit) {
    const tab = await browser.openTab(options);
    try {
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  pullTests(inTab);
  answeredTwiceTests(inTab);
  keyboardTests(inTab);
  languageTests(inTab);
  readableTests(inTab);
});
