import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { ELEVENLABS, withReplacedLibrary } from "./elevenlabs-nachbau.js";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertCallEnded, assertClockRan, buttonNames, CALL_FUNCTIONS, callTools, CLOSE_PX, DROPS, FINGER, hermes, HANGS_UP, MOUSE, says, SENTENCE, WORDS } from "./gespraech-im-browser.js";
import { assertClean, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { PHONE_UNDER_TEST } from "./startbildschirm-im-browser.js";
import { assertReadable, chooseLanguage, DESKTOP_VERSION, inPage } from "./startseite-im-browser.js";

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

const BEHIND_THE_CALL = ["9:41", WORDS.en.caller, WORDS.de.caller];

const { onStart, ask, waitUntilRinging, waitForState, waitForText, answerAtOnce, hangUpAtOnce, openRingingPhone, pullKnob, waitForFocus } = callTools(DESKTOP_VERSION);

async function assertSameAssistant(tab, why) {
  const since = await tab.evaluate("performance.now()");
  await tab.until("Es ist länger her, als ein Assistent sonst anruft", `performance.now() > ${since + LONGER_THAN_ONE_CHANGE_MS}`);
  assert.equal((await tab.evaluate("window.callsSeen")).length, 1, why);
}

function pullTests(inTab) {
  test("Zieht man den Knopf mit der Maus nach rechts, beginnt das Gespräch, und die Zeit läuft ab 0:00. So lange ruft derselbe Assistent an. Legt Hermes auf, klingelt der nächste", () =>
    inTab(LAPTOP, async (tab) => {
      await openRingingPhone(tab);
      await ask(tab, "watchClock()");
      const pull = await pullKnob(tab, MOUSE, FULL_WAY);
      await pull.release();
      await waitForState(tab, "listening");
      await hermes(tab, says(SENTENCE.en));
      await waitForText(tab, SENTENCE.en);
      await tab.until("Überschrift und Telefon nennen denselben Assistenten", onStart("callerIsSteady()"));
      await ask(tab, "watchAssistants()");
      await assertSameAssistant(tab, "Der Assistent wechselt mitten im Gespräch");

      await hermes(tab, HANGS_UP);
      await waitUntilRinging(tab);
      assertClockRan(await tab.evaluate("window.clockSeen"));
      await tab.until("Nach dem Gespräch ruft der nächste Assistent an", "window.callsSeen.length > 1");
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
      await assertSameAssistant(tab, "Der Assistent wechselt, während man den Knopf hält");

      await pull.release();
      await tab.until("Der Knopf steht wieder am Anfang", onStart(`Math.abs(placeOfKnob().left - ${pull.start.left}) <= ${CLOSE_PX}`));
      await tab.until("Nach dem Loslassen ruft der nächste Assistent an", "window.callsSeen.length > 1");
      assert.ok(await ask(tab, `Boolean(phoneButton(${JSON.stringify(WORDS.en.answer)})) && !isInCall("en")`), "Der Anruf ist angenommen, obwohl der Knopf nicht am Ende war");
    }));

  test("Mit dem Finger auf dem Tablet (768×1024) geht Annehmen und Auflegen genauso, und der nächste Anruf beginnt wieder bei 0:00, ohne den Satz aus dem alten", () =>
    inTab(TABLET, async (tab) => {
      await openRingingPhone(tab);
      const pull = await pullKnob(tab, FINGER, FULL_WAY);
      await pull.release();
      await waitForState(tab, "listening");
      await hermes(tab, says(SENTENCE.en));
      await waitForText(tab, SENTENCE.en);
      const spot = await ask(tab, `centerOfButton(${JSON.stringify(WORDS.en.hangUp)})`);
      await FINGER.press(tab, spot);
      await FINGER.release(tab, spot);
      await assertCallEnded(tab);
      await waitUntilRinging(tab);

      await ask(tab, "watchClock()");
      const again = await pullKnob(tab, FINGER, FULL_WAY);
      await again.release();
      await waitForState(tab, "listening");
      assert.ok(!(await ask(tab, `saysOnPhone(${JSON.stringify(SENTENCE.en)})`)), "Im zweiten Anruf steht noch der Satz aus dem ersten");
      await tab.until("Die Uhr des zweiten Anrufs läuft", "window.clockSeen.at(-1)?.seconds >= 1");
      assertClockRan(await tab.evaluate("window.clockSeen"));
    }));
}

function answeredTwiceTests(inTab) {
  async function answerByKeyWhilePulling(tab, share) {
    await openRingingPhone(tab);
    await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
    const pull = await pullKnob(tab, MOUSE, share);
    await tab.press("ArrowRight");
    await waitForState(tab, "listening");
    await pull.release();
  }

  test("Drückt man Pfeil rechts, während die Maus den Knopf am Ende hält, und lässt dann los, läuft nur ein Gespräch: Nach dem Auflegen ist das Mikrofon aus, und der nächste Anruf beginnt bei 0:00", () =>
    inTab(LAPTOP, async (tab) => {
      await answerByKeyWhilePulling(tab, FULL_WAY);
      await tab.settle();
      assert.equal(await tab.evaluate("window.elevenLabs.calls.length"), 1, "Ein Annehmen baut mehr als ein Gespräch auf");
      await hangUpAtOnce(tab);
      await assertCallEnded(tab);
      await waitUntilRinging(tab);

      await ask(tab, "watchClock()");
      await answerAtOnce(tab);
      await tab.until("Die Uhr des nächsten Anrufs läuft", "window.clockSeen.at(-1)?.seconds >= 2");
      assertClockRan(await tab.evaluate("window.clockSeen"));
    }));

  test("Drückt man Pfeil rechts, während man den Knopf zieht, und lässt vor dem Ende los, läuft das Gespräch weiter, und der Assistent wechselt nicht", () =>
    inTab(LAPTOP, async (tab) => {
      await answerByKeyWhilePulling(tab, TOO_SHORT);
      await tab.until("Überschrift und Telefon nennen denselben Assistenten", onStart("callerIsSteady()"));
      await ask(tab, "watchAssistants()");
      await assertSameAssistant(tab, "Der Assistent wechselt mitten im Gespräch");
      assert.ok(await ask(tab, `isInCall("en")`), "Das Gespräch läuft nicht mehr");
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
    test(`Mit ${name} nimmt man den Anruf an. Der Fokus liegt dann auf „Hang up“, nach dem Auflegen wieder auf „Answer call“, und vorgelesen werden immer nur die Knöpfe, die gerade gelten`, () =>
      inTab(LAPTOP, async (tab) => {
        const phone = `document.querySelector(${JSON.stringify(PHONE_UNDER_TEST)})`;
        await openRingingPhone(tab);
        assert.deepEqual(buttonNames(await tab.readAloud(phone)), [WORDS.en.answer], "Vorgelesene Knöpfe am klingelnden Telefon");
        await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
        if (key) await tab.press(key);
        else await ask(tab, click);

        await waitForState(tab, "listening");
        await waitForFocus(tab, WORDS.en.hangUp);
        await tab.settle();
        assert.deepEqual(buttonNames(await tab.readAloud(phone)).sort(), [WORDS.en.hangUp, WORDS.en.mute], "Vorgelesene Knöpfe im Gespräch");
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
      assert.ok(await ask(tab, `Boolean(phoneButton(${JSON.stringify(WORDS.en.answer)})) && !isInCall("en")`), "Der Anruf ist angenommen, obwohl der Knopf nicht am Ende war");
      await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
      await tab.press("Enter");
      await waitForState(tab, "listening");
    }));

  test("Hält man Enter zu lange, zählt es nur einmal: Der angenommene Anruf läuft weiter, und nach dem Auflegen klingelt es weiter", () =>
    inTab(LAPTOP, async (tab) => {
      await openRingingPhone(tab);
      await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
      const answering = await tab.holdKey("Enter");
      await waitForFocus(tab, WORDS.en.hangUp);
      await repeatWhileHeld(answering);
      await answering.release();
      await waitForState(tab, "listening");
      await hermes(tab, says(SENTENCE.en));
      await waitForText(tab, SENTENCE.en);

      const hangingUp = await tab.holdKey("Enter");
      await waitForFocus(tab, WORDS.en.answer);
      await repeatWhileHeld(hangingUp);
      await hangingUp.release();
      assert.ok(await ask(tab, `Boolean(phoneButton(${JSON.stringify(WORDS.en.answer)})) && !isInCall("en")`), "Die zum Auflegen gehaltene Taste hat den nächsten Anruf angenommen");
    }));

  test("Mit „weniger Bewegung“ läuft das Gespräch ohne Animation. Legt Hermes auf, liegt der Fokus wieder auf „Answer call“, und es klingelt weiter Claude", () =>
    inTab({ ...LAPTOP, reducedMotion: true }, async (tab) => {
      await openRingingPhone(tab);
      await ask(tab, "watchAssistants()");
      await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
      await tab.press("Enter");
      await waitForState(tab, "listening");
      await hermes(tab, says(SENTENCE.en));
      await waitForText(tab, SENTENCE.en);
      await tab.settle();
      await hermes(tab, HANGS_UP);
      await waitUntilRinging(tab);
      assert.equal(await ask(tab, "nameOf(document.activeElement)"), WORDS.en.answer, "Nach dem Ende des Gesprächs ist der Fokus verloren");
      assert.deepEqual(await tab.evaluate("window.callsSeen"), [{ headline: "Claude", phone: "Claude" }], "Trotz „weniger Bewegung“ wechselt der Assistent");
      assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ liefen Animationen");
    }));
}

function readableTests(inTab) {
  async function assertTextsReadable(tab, wordings, where) {
    await tab.settle();
    const seen = await tab.evaluate(inPage("whatIsShown()", { scope: PHONE_UNDER_TEST, functions: CALL_FUNCTIONS }));
    const texts = seen.texts.map((entry) => (BEHIND_THE_CALL.includes(entry.text) ? { ...entry, covered: false } : entry));
    const missing = wordings.filter((wording) => !texts.some(({ text }) => text === wording));
    assert.deepEqual(missing, [], `${where}: Das fehlt am Telefon`);
    assertReadable({ ...seen, texts }, where);
  }

  for (const size of SIZES) {
    test(`${size.width}×${size.height}: im Gespräch sind Zeit, Stand, Hermes' Satz, „Mute“ und „Hang up“ auf Englisch und Deutsch vollständig lesbar, ebenso der Satz nach einem Abriss`, () =>
      inTab({ ...size, reducedMotion: true }, async (tab) => {
        await openRingingPhone(tab);
        for (const lang of ["en", "de"]) {
          const where = `${size.width}×${size.height}, ${lang}`;
          const { hangUp, mute, speaking, quoted, noCall, dropped } = WORDS[lang];
          await chooseLanguage(tab, lang);
          await waitUntilRinging(tab, lang);
          await answerAtOnce(tab, lang);
          await waitForState(tab, "listening", lang);
          await hermes(tab, says(SENTENCE[lang]));
          await waitForText(tab, SENTENCE[lang]);
          await assertTextsReadable(tab, [speaking, quoted(SENTENCE[lang]), mute, hangUp], where);
          await hermes(tab, DROPS);
          await waitForText(tab, dropped);
          await assertTextsReadable(tab, [noCall, dropped, hangUp], where);
          await hangUpAtOnce(tab, lang);
        }
      }));
  }
}

describe("Startseite /neu/ am Desktop: Annehmen und Auflegen", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-desktop-annehmen-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function inTab(options, visit) {
    const tab = await browser.openTab({ beforeScripts: [ELEVENLABS], answer: withReplacedLibrary(site.distDir), ...options });
    try {
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  pullTests(inTab);
  answeredTwiceTests(inTab);
  keyboardTests(inTab);
  readableTests(inTab);
});
