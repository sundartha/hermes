import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { assertClockRan, buttonNames, callTools, CLOSE_PX, FINGER, MOUSE, RESULT_STAYS_S, WORDS } from "./gespraech-im-browser.js";
import { assertClean, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";
import { PHONE_UNDER_TEST } from "./startbildschirm-im-browser.js";
import { DESKTOP_VERSION } from "./startseite-im-browser.js";
import { SKIPPABLE_TIME } from "./zeit-ueberspringen.js";

const APP = "https://app.sundartha.com";
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${APP}/api/cookie-consent`;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1280, height: 800 });
const LAPTOP_WITH_STOPPED_CLOCK = Object.freeze({ ...LAPTOP, beforeScripts: [] });
const TABLET = Object.freeze({ width: 768, height: 1024 });

const [FIRST_SENTENCE] = WORDS.en.sentences;
const MS_PER_SECOND = 1000;
const FULL_WAY = 1;
const TOO_SHORT = 0.3;
const LONGER_THAN_ONE_CHANGE_MS = 5000;
const ONE_FRAME_MS = 16;
const UNTIL_KNOB_HAS_GLIDED_MS = 500;
const UNTIL_FIRST_SENTENCE_MS = 900;
const STEP_OF_CALL_MS = 5000;
const MOST_STEPS_OF_CALL = 20;
const DARK_AFTER_HANG_UP_MS = 700;
const STOPPED_CLOCK = Object.freeze({ timeout: ZEITGRENZE_MS });

const { onStart, ask, waitUntilRinging, waitForCall, waitForText, playToTheEnd, answerAtOnce, hangUpAtOnce, openRingingPhone, pullKnob, waitForFocus } = callTools(DESKTOP_VERSION);

async function assistantsAfter(tab, ms) {
  await uhrVorstellen(tab, ms);
  await tab.settle();
  await uhrVorstellen(tab, ONE_FRAME_MS);
  return (await tab.evaluate("window.callsSeen")).map(({ headline }) => headline);
}

async function assertSameAssistant(tab, why) {
  const seen = await assistantsAfter(tab, LONGER_THAN_ONE_CHANGE_MS);
  assert.equal(seen.length, 1, `${why}: ${seen.join(", ")}`);
  await tab.evaluate("window.callsSeen = null");
  return seen[0];
}

async function assertNextAssistantCalls(tab, previous, when) {
  await ask(tab, "watchAssistants()");
  const seen = await assistantsAfter(tab, LONGER_THAN_ONE_CHANGE_MS);
  assert.ok(seen.some((name) => name !== previous), `${when} ruft kein anderer Assistent an, gesehen: ${seen.join(", ")}`);
}

async function letCallEnd(tab) {
  const result = `saysOnPhone(${JSON.stringify(WORDS.en.result)})`;
  for (let step = 0; step < MOST_STEPS_OF_CALL && !(await ask(tab, result)); step += 1) await uhrVorstellen(tab, STEP_OF_CALL_MS);
  assert.ok(await ask(tab, result), `Nach dem Gespräch steht am Telefon nicht „${WORDS.en.result}“`);
  await uhrVorstellen(tab, RESULT_STAYS_S * MS_PER_SECOND + DARK_AFTER_HANG_UP_MS);
}

function pullTests(inTab) {
  test("Zieht man den Knopf mit der Maus nach rechts, beginnt das Gespräch, und die Zeit läuft ab 0:00. So lange ruft derselbe Assistent an. Ist der Beispielanruf vorbei, klingelt der nächste", STOPPED_CLOCK, () =>
    inTab(LAPTOP_WITH_STOPPED_CLOCK, async (tab) => {
      await openRingingPhone(tab, { testuhr: true });
      await ask(tab, "watchClock()");
      const pull = await pullKnob(tab, MOUSE, FULL_WAY);
      await pull.release();
      await waitForCall(tab);
      await uhrVorstellen(tab, UNTIL_FIRST_SENTENCE_MS);
      await waitForText(tab, FIRST_SENTENCE);
      await tab.until("Überschrift und Telefon nennen denselben Assistenten", onStart("callerIsSteady()"));
      await ask(tab, "watchAssistants()");
      const caller = await assertSameAssistant(tab, "Der Assistent wechselt mitten im Gespräch");

      await letCallEnd(tab);
      await waitUntilRinging(tab);
      assertClockRan(await tab.evaluate("window.clockSeen"));
      await assertNextAssistantCalls(tab, caller, "Nach dem Gespräch");
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
      await assertClean(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
    }));

  test("Der Knopf folgt der Maus. Solange man ihn hält, wechselt der Assistent nicht. Lässt man vor dem Ende los, springt der Knopf zurück, und das Telefon klingelt weiter", STOPPED_CLOCK, () =>
    inTab(LAPTOP_WITH_STOPPED_CLOCK, async (tab) => {
      await openRingingPhone(tab, { testuhr: true });
      const pull = await pullKnob(tab, MOUSE, TOO_SHORT);
      const moved = (await ask(tab, "placeOfKnob()")).left - pull.start.left;
      const pulled = pull.end.left - pull.start.left;
      assert.ok(Math.abs(moved - pulled) <= CLOSE_PX, `Die Maus zieht ${Math.round(pulled)} px weit, der Knopf folgt ${Math.round(moved)} px`);

      await tab.until("Überschrift und Telefon nennen denselben Assistenten", onStart("callerIsSteady()"));
      await ask(tab, "watchAssistants()");
      const caller = await assertSameAssistant(tab, "Der Assistent wechselt, während man den Knopf hält");

      await pull.release();
      await tab.until("Der Knopf steht wieder am Anfang", onStart(`Math.abs(placeOfKnob().left - ${pull.start.left}) <= ${CLOSE_PX}`));
      await assertNextAssistantCalls(tab, caller, "Nach dem Loslassen");
      assert.ok(await ask(tab, `Boolean(phoneButton(${JSON.stringify(WORDS.en.answer)})) && !isInCall("en")`), "Der Anruf ist angenommen, obwohl der Knopf nicht am Ende war");
    }));

  test("Mit dem Finger auf dem Tablet (768×1024) geht Annehmen und Auflegen genauso, und der nächste Anruf beginnt wieder bei 0:00, ohne den Satz aus dem alten", () =>
    inTab(TABLET, async (tab) => {
      await openRingingPhone(tab);
      const pull = await pullKnob(tab, FINGER, FULL_WAY);
      await pull.release();
      await waitForCall(tab);
      await waitForText(tab, FIRST_SENTENCE);
      const spot = await ask(tab, `centerOfButton(${JSON.stringify(WORDS.en.hangUp)})`);
      await FINGER.press(tab, spot);
      await FINGER.release(tab, spot);
      await waitUntilRinging(tab);

      await ask(tab, "watchClock()");
      const again = await pullKnob(tab, FINGER, FULL_WAY);
      await again.release();
      await waitForCall(tab);
      assert.ok(!(await ask(tab, `saysOnPhone(${JSON.stringify(FIRST_SENTENCE)})`)), "Im zweiten Anruf steht noch der Satz aus dem ersten");
      await tab.until("Die Uhr des zweiten Anrufs läuft", "window.clockSeen.at(-1)?.seconds >= 1");
      assertClockRan(await tab.evaluate("window.clockSeen"));
    }));
}

function answeredTwiceTests(inTab) {
  async function answerByKeyWhilePulling(tab, share, { testuhr = false } = {}) {
    await openRingingPhone(tab, { testuhr });
    await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
    const pull = await pullKnob(tab, MOUSE, share);
    await tab.press("ArrowRight");
    if (testuhr) await uhrVorstellen(tab, UNTIL_KNOB_HAS_GLIDED_MS);
    await waitForCall(tab);
    await pull.release();
  }

  test("Drückt man Pfeil rechts, während die Maus den Knopf am Ende hält, und lässt dann los, läuft nur ein Gespräch: Nach dem Auflegen klingelt es, und der nächste Anruf beginnt bei 0:00", () =>
    inTab(LAPTOP, async (tab) => {
      await answerByKeyWhilePulling(tab, FULL_WAY);
      await tab.settle();
      const shown = await ask(tab, `WORDS.en.sentences.filter((sentence) => textOnPhone().split(sentence.toLowerCase()).length > 1)`);
      assert.ok(shown.length <= 1, `Es laufen zwei Beispielanrufe: ${shown.join(" | ")}`);
      await hangUpAtOnce(tab);
      await waitUntilRinging(tab);

      await ask(tab, "watchClock()");
      await answerAtOnce(tab);
      await tab.until("Die Uhr des nächsten Anrufs läuft", "window.clockSeen.at(-1)?.seconds >= 2");
      assertClockRan(await tab.evaluate("window.clockSeen"));
    }));

  test("Drückt man Pfeil rechts, während man den Knopf zieht, und lässt vor dem Ende los, läuft das Gespräch weiter, und der Assistent wechselt nicht", STOPPED_CLOCK, () =>
    inTab(LAPTOP_WITH_STOPPED_CLOCK, async (tab) => {
      await answerByKeyWhilePulling(tab, TOO_SHORT, { testuhr: true });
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

        await waitForCall(tab);
        await waitForFocus(tab, WORDS.en.hangUp);
        await tab.settle();
        assert.deepEqual(buttonNames(await tab.readAloud(phone)).sort(), [WORDS.en.hangUp, WORDS.en.sound], "Vorgelesene Knöpfe im Gespräch");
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
      await waitForCall(tab);
    }));

  test("Hält man Enter zu lange, zählt es nur einmal: Der angenommene Anruf läuft weiter, und nach dem Auflegen klingelt es weiter", () =>
    inTab(LAPTOP, async (tab) => {
      await openRingingPhone(tab);
      await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
      const answering = await tab.holdKey("Enter");
      await waitForFocus(tab, WORDS.en.hangUp);
      await repeatWhileHeld(answering);
      await answering.release();
      await waitForCall(tab);
      await waitForText(tab, FIRST_SENTENCE);

      const hangingUp = await tab.holdKey("Enter");
      await waitForFocus(tab, WORDS.en.answer);
      await repeatWhileHeld(hangingUp);
      await hangingUp.release();
      await waitUntilRinging(tab);
      assert.ok(await ask(tab, `Boolean(phoneButton(${JSON.stringify(WORDS.en.answer)})) && !isInCall("en")`), "Die zum Auflegen gehaltene Taste hat den nächsten Anruf angenommen");
    }));

  test("Mit „weniger Bewegung“ läuft das Gespräch ohne Animation. Ist er vorbei, liegt der Fokus wieder auf „Answer call“, und es klingelt weiter Claude", () =>
    inTab({ ...LAPTOP, reducedMotion: true }, async (tab) => {
      await openRingingPhone(tab);
      await ask(tab, "watchAssistants()");
      await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
      await tab.press("Enter");
      await waitForCall(tab);
      await waitForText(tab, FIRST_SENTENCE);
      await tab.settle();
      await playToTheEnd(tab);
      await waitUntilRinging(tab);
      assert.equal(await ask(tab, "nameOf(document.activeElement)"), WORDS.en.answer, "Nach dem Ende des Gesprächs ist der Fokus verloren");
      assert.deepEqual(await tab.evaluate("window.callsSeen"), [{ headline: "Claude", phone: "Claude" }], "Trotz „weniger Bewegung“ wechselt der Assistent");
      assert.deepEqual(await tab.motions(), [], "Trotz „weniger Bewegung“ liefen Animationen");
    }));
}

describe("Startseite am Desktop: Annehmen und Auflegen", { skip: SKIP }, () => {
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

  async function inTab(options, visit) {
    const tab = await browser.openTab({ beforeScripts: [SKIPPABLE_TIME], ...options });
    try {
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  pullTests(inTab);
  answeredTwiceTests(inTab);
  keyboardTests(inTab);
});
