import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { callLater, conversationBench, DESKTOP, PHONE_NODE, SKIP, waitUntilCalling } from "./gespraech-ablauf-im-browser.js";
import { DROPS, HANGS_UP, hermes, says, SENTENCE, WORDS } from "./gespraech-im-browser.js";
import { chooseLanguage } from "./startseite-im-browser.js";

const ODD_REPEATS_WHILE_HELD = 3;

function muteTools({ onStart }) {
  const muteButton = (lang) => `phoneButton(${JSON.stringify(WORDS[lang].mute)})`;

  async function waitForMuteButton(tab, lang = "en") {
    await tab.until(`Am Telefon steht der Knopf „${WORDS[lang].mute}“`, onStart(`Boolean(${muteButton(lang)})`));
  }

  async function pressMute(tab, lang = "en") {
    await waitForMuteButton(tab, lang);
    await tab.clickOn(`Knopf „${WORDS[lang].mute}“`, onStart(muteButton(lang)));
  }

  async function spokenMuteButton(tab, lang = "en") {
    return (await tab.readAloud(PHONE_NODE)).find(({ role, name }) => role === "button" && name === WORDS[lang].mute);
  }

  async function assertMuted(tab, muted, lang = "en") {
    assert.equal(await hermes(tab, "hearsVisitor()"), !muted, muted ? "Das Mikrofon des Gesprächs sendet noch" : "Das Mikrofon des Gesprächs ist stumm");
    assert.equal((await spokenMuteButton(tab, lang))?.pressed, String(muted), `Ein Vorleseprogramm erfährt am Knopf „${WORDS[lang].mute}“ nicht, ob man stumm ist`);
  }

  return { muteButton, waitForMuteButton, pressMute, spokenMuteButton, assertMuted };
}

function mutingTests({ inTab, tools }) {
  const { ask, waitForState, answerAtOnce } = tools;
  const { muteButton, waitForMuteButton, pressMute, spokenMuteButton, assertMuted } = muteTools(tools);

  test("„Mute“ steht neben „Hang up“, lässt sich aber erst drücken, wenn die Leitung steht", () =>
    inTab({}, async (tab) => {
      await callLater(tab);
      await answerAtOnce(tab);
      await waitForState(tab, "connecting");
      await waitUntilCalling(tab);
      await waitForMuteButton(tab);
      await tab.settle();
      const [mute, hangUp] = await ask(tab, `[${muteButton("en")}, phoneButton(${JSON.stringify(WORDS.en.hangUp)})].map((button) => button.getBoundingClientRect().toJSON())`);
      assert.ok(mute.right <= hangUp.left || hangUp.right <= mute.left, "„Mute“ und „Hang up“ überdecken sich");
      assert.ok(mute.top < hangUp.bottom && hangUp.top < mute.bottom, "„Mute“ steht nicht neben „Hang up“");
      assert.equal((await spokenMuteButton(tab))?.disabled, true, "Ein Vorleseprogramm erfährt nicht, dass „Mute“ noch nicht geht");
      await ask(tab, `${muteButton("en")}.click()`);

      await hermes(tab, "connect()");
      await waitForState(tab, "listening");
      await assertMuted(tab, false);
      assert.ok(!(await spokenMuteButton(tab)).disabled, "„Mute“ lässt sich auch bei stehender Leitung nicht drücken");
      await pressMute(tab);
      await waitForState(tab, "muted");
    }));

  test("Ein Druck auf „Mute“ schaltet das Mikrofon stumm, und „You’re muted“ steht da, solange Hermes nicht spricht. Ein zweiter Druck hebt es auf, und das Gespräch läuft die ganze Zeit weiter", () =>
    inTab({}, async (tab) => {
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
      await pressMute(tab);
      await waitForState(tab, "muted");
      await assertMuted(tab, true);
      assert.ok(!(await ask(tab, `saysOnPhone(${JSON.stringify(WORDS.en.listening)})`)), "Neben „You’re muted“ steht noch, dass Hermes zuhört");

      await hermes(tab, says(SENTENCE.en));
      await waitForState(tab, "speaking");
      assert.ok(!(await ask(tab, `saysOnPhone(${JSON.stringify(WORDS.en.muted)})`)), "Während Hermes spricht, steht „You’re muted“ da");
      await assertMuted(tab, true);
      await hermes(tab, `mode("listening")`);
      await waitForState(tab, "muted");

      await pressMute(tab);
      await waitForState(tab, "listening");
      await assertMuted(tab, false);
      assert.equal(await tab.evaluate("window.elevenLabs.lastCall().state"), "läuft", "Stummschalten beendet das Gespräch");
    }));

  test("Schaltet man sich stumm, während Hermes spricht, bleibt „Hermes is speaking“ stehen, und danach steht „You’re muted“ da", () =>
    inTab({}, async (tab) => {
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
      await hermes(tab, says(SENTENCE.en));
      await waitForState(tab, "speaking");
      await pressMute(tab);
      await assertMuted(tab, true);
      await waitForState(tab, "speaking");
      await hermes(tab, `mode("listening")`);
      await waitForState(tab, "muted");
    }));

  test("Wechselt man stumm die Sprache, wechseln Knopf und „You’re muted“ mit, und man bleibt stumm", () =>
    inTab({}, async (tab) => {
      await answerAtOnce(tab);
      await waitForState(tab, "listening");
      await pressMute(tab);
      await waitForState(tab, "muted");
      await chooseLanguage(tab, "de");
      await waitForState(tab, "muted", "de");
      await assertMuted(tab, true, "de");
      await pressMute(tab, "de");
      await waitForState(tab, "listening", "de");
      await assertMuted(tab, false, "de");
    }));
}

function endOfMutedCallTests({ inTab, tools }) {
  const { ask, waitForState, waitForText, waitForFocus, answerAtOnce, hangUpAtOnce, waitUntilRinging } = tools;
  const { muteButton, waitForMuteButton, pressMute, assertMuted } = muteTools(tools);

  for (const { how, ends } of [
    { how: "Legt man stumm auf", ends: (tab) => hangUpAtOnce(tab) },
    { how: "Reißt das Gespräch ab, während man stumm ist, und legt man nach dem Fehlersatz auf", ends: async (tab) => {
      await hermes(tab, DROPS);
      await waitForText(tab, WORDS.en.dropped);
      assert.ok(!(await ask(tab, `saysOnPhone(${JSON.stringify(WORDS.en.muted)})`)), "Neben dem Fehlersatz steht noch „You’re muted“");
      await hangUpAtOnce(tab);
    } },
  ]) {
    test(`${how}, beginnt das nächste Gespräch nicht stumm`, () =>
      inTab({}, async (tab) => {
        await answerAtOnce(tab);
        await waitForState(tab, "listening");
        await pressMute(tab);
        await waitForState(tab, "muted");
        await ends(tab);
        await waitUntilRinging(tab);
        await answerAtOnce(tab);
        await waitForState(tab, "listening");
        await assertMuted(tab, false);
        await pressMute(tab);
        await waitForState(tab, "muted");
        await assertMuted(tab, true);
      }));
  }

  test("Mit der Tastatur erreicht man „Mute“, sieht dort den Fokus, und eine gehaltene Taste zählt nur einmal. Legt Hermes dann auf, liegt der Fokus wieder auf „Answer call“", () =>
    inTab({}, async (tab) => {
      await ask(tab, `phoneButton(${JSON.stringify(WORDS.en.answer)}).focus()`);
      await tab.press("Enter");
      await waitForState(tab, "listening");
      await waitForFocus(tab, WORDS.en.hangUp);
      await waitForMuteButton(tab);
      await ask(tab, `${muteButton("en")}.focus()`);
      await waitForFocus(tab, WORDS.en.mute);
      const { focused, resting } = await ask(tab, "looksOfFocusedButton()");
      assert.notEqual(focused, resting, "„Mute“ zeigt den Fokus nicht");

      const key = await tab.holdKey("Enter");
      for (let count = 0; count < ODD_REPEATS_WHILE_HELD; count += 1) await key.repeat();
      await key.release();
      await waitForState(tab, "muted");
      await assertMuted(tab, true);

      await hermes(tab, HANGS_UP);
      await waitUntilRinging(tab);
      await waitForFocus(tab, WORDS.en.answer);
    }));
}

describe("Startseite /neu/ am Desktop: Im Gespräch kann man sich stumm schalten", { skip: SKIP }, () => {
  const kit = conversationBench(DESKTOP);
  mutingTests(kit);
  endOfMutedCallTests(kit);
});
