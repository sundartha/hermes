import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { WIDGET_SCHLUESSEL } from "../../../src/ui/widgets/gemeinsam/woerterbuch.ts";
import {
  askCard, askMotion, assertCardShows, assertWingRests, cardExpression, DESKTOP, EVERY_FRAME_TAKES_16_MS, goToScene, letStoryRun, PHONE, readCard, scrollsFromLoad, SENATE, shownCard, STORY_CLOCK, TAVERN,
  fastForwardUntilCardReads, untilCard, untilCardMoves, untilCardReads, whatCoversOnCard, whenCardRests,
} from "./anrufkarte-im-browser.js";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, findChrome, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { chooseLanguage, HALF } from "./startseite-im-browser.js";

const GATEWAY_NAMED_IN_RENDER_YAML_CONNECT_SRC = "https://app.sundartha.com";
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const SMALL_PHONE = Object.freeze({ ...PHONE, width: 320, height: 568 });
const HALF_WINDOW = Object.freeze({ width: 740, height: 990 });
const TABLET = Object.freeze({ width: 820, height: 1180 });
const BROWSER_LANGUAGE = Object.freeze({ en: "en-US", de: "de-DE" });
const ROUNDING_PX = 1;
const ONE_MINUTE_MS = 60_000;
const CARD_WIDTH_ON_PHONE_PX = 339;
const CARD_WIDTH_ON_DESKTOP_PX = 396;
const SPEECH = `document.querySelector('[data-geschichte] [data-blase="c1"]')`;
const NEXT_STOP = "In the Senate";
const WALK_STEPS = 15;
const FAST = Object.freeze({ stepPx: 4, everyFrames: 1 });
const SLOW = Object.freeze({ stepPx: 1, everyFrames: 6 });
const FRAMES_UNTIL_CARD_STOPS = 10;
const OBSERVED_FRAMES = 60;
const FRAMES_WITHIN_ONE_SENTENCE = 5;

const CARD = Object.freeze({
  en: {
    dialing: { shows: ["Hermes is calling The Laurel Tavern.", "Assignment", "Book a cook for tonight, 40 guests.", "Cancel call"], hides: ["0:06", "0:38", "Result"] },
    talking: { shows: ["Hermes is speaking with The Laurel Tavern.", "0:06", "Cancel call"], hides: ["0:38", "Result"] },
    inTray: {
      noSentence: ["Assignment", "Book a cook for tonight, 40 guests."],
      first: ["Hello, this is Hermes. I’m calling for Julius Caesar. Can you cook for 40 guests tonight?"],
      second: ["The Laurel Tavern", "40 guests? Tonight?"],
      third: ["The Laurel Tavern", "For Caesar: yes. I’ll be there at 6 pm."],
    },
    done: { shows: ["Hermes was with The Laurel Tavern.", "0:38", "The cook arrives at 6 pm and cooks for 40 guests."], hides: ["0:06", "Cancel call", "A person", "Assignment", "Book a cook for tonight, 40 guests.", "For Caesar: yes. I’ll be there at 6 pm."] },
  },
  de: {
    dialing: { shows: ["Hermes ruft die Taverne zum Lorbeer an.", "Auftrag", "Koch für heute Abend buchen, 40 Gäste.", "Anruf abbrechen"], hides: ["0:06", "0:38", "Ergebnis"] },
    talking: { shows: ["Hermes spricht mit der Taverne zum Lorbeer.", "0:06", "Anruf abbrechen"], hides: ["0:38", "Ergebnis"] },
    inTray: {
      noSentence: ["Auftrag", "Koch für heute Abend buchen, 40 Gäste."],
      first: ["Guten Tag, hier ist Hermes. Ich rufe für Julius Caesar an. Kochen Sie heute Abend für 40 Gäste?"],
      second: ["Taverne zum Lorbeer", "40 Gäste? Heute Abend?"],
      third: ["Taverne zum Lorbeer", "Für Caesar: ja. Um 18 Uhr bin ich da."],
    },
    done: { shows: ["Hermes war bei der Taverne zum Lorbeer.", "0:38", "Der Koch kommt um 18 Uhr und kocht für 40 Gäste."], hides: ["0:06", "Anruf abbrechen", "A person", "Auftrag", "Koch für heute Abend buchen, 40 Gäste.", "Für Caesar: ja. Um 18 Uhr bin ich da."] },
  },
});

const [HERMES_DIALS] = CARD.en.dialing.shows;
const [HERMES_TALKS] = CARD.en.talking.shows;
const [CALL_HAS_ENDED] = CARD.en.done.shows;
const [FIRST_SENTENCE] = CARD.en.inTray.first;
const [, SECOND_SENTENCE] = CARD.en.inTray.second;
const [, SECOND_SENTENCE_IN_GERMAN] = CARD.de.inTray.second;
const [, THIRD_SENTENCE] = CARD.en.inTray.third;
const talkingWith = ({ talking, inTray }, latest) => ({
  shows: [...talking.shows, ...inTray[latest]],
  hides: [...talking.hides, ...Object.values(inTray).flat().filter((text) => !inTray[latest].includes(text))],
});

const lastSentenceAfterHangingUp = ({ done, inTray }) => {
  const [headline, duration, result] = done.shows;
  return { shows: [headline, duration, ...inTray.third], hides: [result] };
};

const FOOTER_TEXT = /^(?:\d+:\d\d|Cancel call|Anruf abbrechen)$/u;
const onPhone = ({ shows, hides }) => ({ shows: shows.filter((text) => !FOOTER_TEXT.test(text)), hides });

const CLOCK_THAT_CAN_JUMP = `(() => {
  const [now, date] = [performance.now.bind(performance), Date.now];
  window.jumpedMs = 0;
  performance.now = () => now() + window.jumpedMs;
  Date.now = () => date() + window.jumpedMs;
})();`;
const TWO_FRAMES_LATER = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))).then(() => null)";

async function placeOnScreen() {
  await whenCardRests();
  const { left, top, right, bottom, width } = shownCard().getBoundingClientRect();
  return { width, outside: { "links": Math.min(0, left), "oben": Math.min(0, top), "rechts": Math.max(0, right - innerWidth), "unten": Math.max(0, bottom - innerHeight) } };
}

async function placeOfCancelButton() {
  await whenCardRests();
  return shownCard().querySelector("[data-cancel]").getBoundingClientRect().toJSON();
}

async function sizesOfTextsOnCard() {
  await whenCardRests();
  const nodes = document.createTreeWalker(shownCard(), NodeFilter.SHOW_TEXT);
  const sizes = [];
  while (nodes.nextNode()) {
    const text = nodes.currentNode;
    if (!text.data.trim() || !isShown(text.parentElement)) continue;
    const range = document.createRange();
    range.selectNodeContents(text);
    const { width, height } = range.getBoundingClientRect();
    sizes.push(`${text.data.trim()}: ${Math.round(width)} × ${Math.round(height)} px`);
  }
  return sizes;
}

function spreadLettersOfStory() {
  for (const story of document.querySelectorAll("[data-geschichte]")) story.style.letterSpacing = "5px";
  const { host } = shownCard().getRootNode();
  return getComputedStyle(host.parentElement).letterSpacing;
}

function countClicksOnCard() {
  const card = shownCard();
  window.clicksOnCard = 0;
  addEventListener("click", (event) => { if (event.composedPath().includes(card)) window.clicksOnCard += 1; }, true);
}

function focusSkipButtonBeforeCard() {
  const skip = [...document.querySelectorAll('[data-geschichte] [data-teil="skip"]')].find((button) => button.checkVisibility());
  skip.focus({ preventScroll: true });
  return document.activeElement === skip;
}

let site;
let served;
let browser;

async function openTavern(context, { screen = DESKTOP, lang = "en", clock = STORY_CLOCK, beforeScripts = [], reducedMotion = false } = {}) {
  const tab = await browser.openTab({ ...screen, browserLanguage: BROWSER_LANGUAGE[lang], beforeScripts: [clock, ...beforeScripts], reducedMotion });
  context.after(() => tab.close());
  await tab.open("/");
  await goToScene(tab, TAVERN);
  return tab;
}

async function visitSenateAndReturn(tab) {
  await goToScene(tab, SENATE);
  await letStoryRun(tab);
  await tab.evaluate("window.fastForward = true");
  await tab.until("Im Senat steht die Rede auf der Bühne", `${SPEECH}.hidden === false`);
  await tab.evaluate("window.fastForward = false");
  await goToScene(tab, TAVERN);
}

function storyInOrder() {
  for (const lang of ["en", "de"]) {
    const card = CARD[lang];

    test(`Wer am Desktop in der Taverne ankommt, sieht auf der Karte ohne Zutun nacheinander Wählen, immer nur den neuesten Satz des Gesprächs, die Zusage des Kochs und das Ergebnis (${lang})`, async (context) => {
      const tab = await openTavern(context, { lang });
      await assertCardShows(tab, card.dialing, "nach der Ankunft");
      await assertCardShows(tab, talkingWith(card, "first"), "beim ersten Satz");
      await assertCardShows(tab, talkingWith(card, "second"), "beim zweiten Satz");
      await assertCardShows(tab, lastSentenceAfterHangingUp(card), "bei der Zusage des Kochs");
      await assertCardShows(tab, card.done, "nach dem Gespräch");
    });

    test(`Wer am Desktop aus dem Senat in die Taverne zurückkommt, sieht den Anruf wieder von vorn, vom Wählen bis zum ersten Satz (${lang})`, async (context) => {
      const tab = await openTavern(context, { lang });
      await assertCardShows(tab, card.done, "nach dem Gespräch");
      await visitSenateAndReturn(tab);
      await assertCardShows(tab, card.dialing, "nach der Rückkehr");
      await assertCardShows(tab, talkingWith(card, "first"), "beim ersten Satz nach der Rückkehr");
    });

    test(`Wer am Handy in der Taverne ankommt, sieht auf der Karte Wählen, Gespräch und Ergebnis, nach der Rückkehr aus dem Senat wieder das Wählen (${lang})`, async (context) => {
      const tab = await openTavern(context, { screen: PHONE, lang });
      await assertCardShows(tab, onPhone(card.dialing), "nach der Ankunft");
      await assertCardShows(tab, onPhone(talkingWith(card, "noSentence")), "sobald jemand abnimmt");
      await assertCardShows(tab, onPhone(card.done), "nach dem Gespräch");
      await visitSenateAndReturn(tab);
      await assertCardShows(tab, onPhone(card.dialing), "nach der Rückkehr");
    });
  }
}

function resultOnPhone() {
  for (const lang of ["en", "de"]) {
    const { done } = CARD[lang];

    for (const [situation, screen, reducedMotion] of [["Am Handy", PHONE, false], ["Am kleinen Handy", SMALL_PHONE, false], ["Am Handy mit „weniger Bewegung“", PHONE, true], ["Im halb breiten Fenster", HALF_WINDOW, false]]) {
      test(`${situation} ist nach dem Gespräch das Ergebnis des Anrufs ganz zu lesen, weder Flügel noch Sprechblase oder Zettel „Gastmahl“ liegen davor (${lang})`, async (context) => {
        const tab = await openTavern(context, { screen, lang, reducedMotion });
        await assertCardShows(tab, screen === HALF_WINDOW ? done : onPhone(done), "nach dem Gespräch");
        await letStoryRun(tab);
        assert.deepEqual(await whatCoversOnCard(tab, await readCard(tab)), [], "Das liegt vor den Texten der Karte");
      });
    }
  }
}

function waitingAndLanguage() {
  test("Dauert ein Satz des Gesprächs eine Minute, zeigt die Karte weiter die Dauer 0:06", async (context) => {
    const tab = await openTavern(context, { beforeScripts: [CLOCK_THAT_CAN_JUMP] });
    await assertCardShows(tab, talkingWith(CARD.en, "second"), "beim zweiten Satz");
    await tab.evaluate(`window.jumpedMs += ${ONE_MINUTE_MS}`);
    await tab.evaluate(TWO_FRAMES_LATER);
    const durations = (await readCard(tab)).filter((text) => /^\d+:\d\d$/u.test(text));
    assert.deepEqual(durations, ["0:06"], "Dauer auf der Karte nach einer Minute Warten");
  });

  for (const [state, expected] of [
    ["beim Wählen", (card) => card.dialing],
    ["im Gespräch", (card) => talkingWith(card, "second")],
    ["beim Ergebnis", (card) => card.done],
  ]) {
    test(`Wer ${state} im Fuß die Sprache umschaltet, liest die Karte ohne Scrollen ganz auf Deutsch und danach wieder auf Englisch`, async (context) => {
      const tab = await openTavern(context);
      await assertCardShows(tab, expected(CARD.en), state);
      await chooseLanguage(tab, "de");
      await assertCardShows(tab, expected(CARD.de), `${state}, nach dem Umschalten auf DE`);
      const english = (await readCard(tab)).filter((text) => WIDGET_SCHLUESSEL.includes(text));
      assert.deepEqual(english, [], "Englische Beschriftungen auf der deutschen Karte");
      await chooseLanguage(tab, "en");
      await assertCardShows(tab, expected(CARD.en), `${state}, nach dem Umschalten auf EN`);
    });
  }
}

function sentenceInOtherLanguage() {
  test("Schaltet ein Besucher im Gespräch die Sprache um, steht der Satz sofort ganz in der neuen Sprache da und läuft nicht noch einmal Wort für Wort", async (context) => {
    const tab = await openTavern(context, { clock: EVERY_FRAME_TAKES_16_MS });
    await fastForwardUntilCardReads(tab, "Der erste Satz des Gesprächs", FIRST_SENTENCE);
    await untilCardReads(tab, "Der zweite Satz des Gesprächs", SECOND_SENTENCE);
    await askMotion(tab, `framesLater(${FRAMES_WITHIN_ONE_SENTENCE})`);
    await askMotion(tab, "recordTray()");
    await chooseLanguage(tab, "de");
    await untilCardReads(tab, "Nach dem Umschalten auf DE der zweite Satz auf Deutsch", SECOND_SENTENCE_IN_GERMAN);
    assert.deepEqual(await tab.evaluate("window.trayWay"), [CARD.en, CARD.de].map(({ inTray }) => inTray.second.join(": ")), "Texte im Fach der Reihe nach");
  });
}

function placeAndPolicy() {
  for (const [name, screen, width] of [["Handy", PHONE, CARD_WIDTH_ON_PHONE_PX], ["Desktop", DESKTOP, CARD_WIDTH_ON_DESKTOP_PX]]) {
    test(`Die Karte ist am ${name} (${screen.width} px) ${width} px breit`, async (context) => {
      const tab = await openTavern(context, { screen });
      await assertCardShows(tab, screen === PHONE ? onPhone(CARD.en.dialing) : CARD.en.dialing, "beim Wählen");
      const place = await askCard(tab, "placeOnScreen()", [placeOnScreen, whenCardRests]);
      assert.ok(Math.abs(place.width - width) <= ROUNDING_PX, `Die Karte ist ${place.width} px breit, erwartet sind ${width} px`);
    });
  }

  for (const screen of [PHONE, TABLET, DESKTOP]) {
    test(`Die Karte liegt bei ${screen.width} px Breite ganz im Bild, ohne waagrechten Überlauf, Skriptfehler oder Verstoß gegen die Inhaltsrichtlinie`, async (context) => {
      const tab = await openTavern(context, { screen });
      await assertCardShows(tab, screen === PHONE ? onPhone(CARD.en.dialing) : CARD.en.dialing, "beim Wählen");
      const { outside } = await askCard(tab, "placeOnScreen()", [placeOnScreen, whenCardRests]);
      assert.deepEqual(outside, { "links": 0, "oben": 0, "rechts": 0, "unten": 0 }, "So viele Pixel der Karte liegen außerhalb des Bildes");
      for (let step = 0; step <= WALK_STEPS; step += 1) {
        await goToScene(tab, TAVERN + ((SENATE - TAVERN) * step) / WALK_STEPS);
        await tab.evaluate(TWO_FRAMES_LATER);
      }
      await assertClean(tab);
      assert.deepEqual(tab.scriptErrors, [], "Skriptfehler beim Durchscrollen");
    });
  }
}

function ornament() {
  test("Mit Tab springt der Fokus vom Knopf „Skip“ über die Karte hinweg zum nächsten Halt der Geschichte", async (context) => {
    const tab = await openTavern(context);
    await assertCardShows(tab, CARD.en.dialing, "beim Wählen");
    assert.ok(await askCard(tab, "focusSkipButtonBeforeCard()", [focusSkipButtonBeforeCard]), "Testaufbau: „Skip“ hat den Fokus");
    await tab.press("Tab");
    assert.equal(await tab.evaluate(`document.activeElement.getAttribute("aria-label")`), NEXT_STOP, "Hier steht der Fokus nach Tab");
  });

  test("Ein Vorleseprogramm liest von der Karte nichts vor", async (context) => {
    const tab = await openTavern(context);
    await assertCardShows(tab, CARD.en.dialing, "beim Wählen");
    assert.deepEqual(await tab.readAloud(cardExpression), []);
  });

  test("Ein Klick auf „Cancel call“ geht durch die Karte hindurch", async (context) => {
    const tab = await openTavern(context);
    await assertCardShows(tab, CARD.en.dialing, "beim Wählen");
    await askCard(tab, "countClicksOnCard()", [countClicksOnCard]);
    const { left, top, width, height } = await askCard(tab, "placeOfCancelButton()", [placeOfCancelButton, whenCardRests]);
    await tab.clickAt(left + width / HALF, top + height / HALF);
    assert.equal(await tab.evaluate("window.clicksOnCard"), 0, "Klicks, die auf der Karte ankommen");
    await assertCardShows(tab, CARD.en.dialing, "nach dem Klick");
  });

  test("Auf einem dunkel eingestellten Gerät hat die Karte dieselben Farben wie auf einem hellen", async (context) => {
    const tab = await openTavern(context);
    await assertCardShows(tab, CARD.en.dialing, "beim Wählen");
    const colors = "(({ backgroundColor, color }) => ({ backgroundColor, color }))(getComputedStyle(shownCard()))";
    const setScheme = (value) => tab.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
    await setScheme("light");
    const onLightDevice = await askCard(tab, colors);
    await setScheme("dark");
    assert.ok(await tab.evaluate(`matchMedia("(prefers-color-scheme: dark)").matches`), "Testaufbau: das Gerät ist dunkel eingestellt");
    assert.deepEqual(await askCard(tab, colors), onLightDevice);
  });

  test("Bekommt die Geschichte einen anderen Buchstabenabstand, behält jeder Text auf der Karte seine Größe", async (context) => {
    const tab = await openTavern(context);
    await assertCardShows(tab, CARD.en.dialing, "beim Wählen");
    const measure = () => askCard(tab, "sizesOfTextsOnCard()", [sizesOfTextsOnCard, whenCardRests]);
    const before = await measure();
    assert.equal(await askCard(tab, "spreadLettersOfStory()", [spreadLettersOfStory]), "5px", "Testaufbau: Buchstabenabstand direkt um die Karte");
    assert.deepEqual(await measure(), before);
  });
}

async function startScrolling(tab, pace) {
  await askMotion(tab, `keepScrolling(${JSON.stringify(pace)})`);
  await askMotion(tab, `framesLater(${FRAMES_UNTIL_CARD_STOPS})`);
}

const stopScrolling = (tab) => tab.evaluate("window.stillScrolling = false");

async function assertCardStandsStill(tab, situation) {
  const seen = await askMotion(tab, `differentPictures(${OBSERVED_FRAMES})`);
  assert.deepEqual(seen, { "Flügel": 1, "Lichter": 1 }, `${situation}: verschiedene Ansichten in ${OBSERVED_FRAMES} Bildern, bei Stillstand je eine`);
}

function stillWhileScrolling() {
  const openWithSteadyFrames = (context, screen, beforeScripts = []) => openTavern(context, { screen, clock: EVERY_FRAME_TAKES_16_MS, beforeScripts });

  for (const [name, screen, pace] of [["am Handy zügig", PHONE, FAST], ["am Handy langsam, mit 96 ms zwischen zwei Schritten,", PHONE, SLOW], ["am Desktop zügig", DESKTOP, FAST]]) {
    test(`Solange ein Besucher ${name} scrollt, stehen Flügel und Lichter der Karte still, danach bewegen sie sich weiter`, async (context) => {
      const tab = await openWithSteadyFrames(context, screen);
      await untilCardMoves(tab, "Vor dem Scrollen");
      await startScrolling(tab, pace);
      await assertCardStandsStill(tab, "Beim Scrollen");
      await stopScrolling(tab);
      await untilCardMoves(tab, "Nach dem Scrollen");
    });
  }

  test("Scrollt niemand, bewegen sich Flügel und Lichter der Karte auch während des Gesprächs", async (context) => {
    const tab = await openWithSteadyFrames(context, DESKTOP);
    await fastForwardUntilCardReads(tab, "Der erste Satz des Gesprächs", FIRST_SENTENCE);
    await untilCardMoves(tab, "Im Gespräch");
  });

  test("Wird der Flügel erst fertig, während der Besucher schon scrollt, ist er zu sehen und steht still, bis das Scrollen ruht", async (context) => {
    const tab = await openWithSteadyFrames(context, PHONE, ["window.timersWait = true;"]);
    await untilCardReads(tab, "Die Karte beim Wählen", HERMES_DIALS);
    await startScrolling(tab, FAST);
    assert.equal(await askCard(tab, `shownCard().querySelector("canvas")`), null, "Testaufbau: der bewegte Flügel ist noch nicht fertig");
    await tab.evaluate("window.timersWait = false");
    await askMotion(tab, `framesLater(${FRAMES_UNTIL_CARD_STOPS})`);
    assert.equal(await askMotion(tab, "wingIsVisible()"), true, "Der Flügel ist beim Scrollen zu sehen");
    await assertCardStandsStill(tab, "Beim Scrollen");
    await stopScrolling(tab);
    await untilCardMoves(tab, "Nach dem Scrollen");
  });

  test("Kommt das Ergebnis, während der Besucher scrollt, steht es sofort und voll sichtbar auf der Karte", async (context) => {
    const tab = await openWithSteadyFrames(context, DESKTOP);
    await fastForwardUntilCardReads(tab, "Der dritte Satz des Gesprächs", THIRD_SENTENCE);
    await assertWingRests(tab, "bei der Büste", "Im Gespräch");
    await startScrolling(tab, FAST);
    await fastForwardUntilCardReads(tab, "Das Ergebnis beim Scrollen", CALL_HAS_ENDED);
    await untilCard(tab, "Das Ergebnis ist beim Scrollen voll sichtbar", "resultIsOpaque()");
  });

  test("Kommt der nächste Satz, während der Besucher scrollt, steht er sofort ganz da und wird danach nicht noch einmal nachgespielt", async (context) => {
    const tab = await openWithSteadyFrames(context, DESKTOP);
    await fastForwardUntilCardReads(tab, "Der erste Satz des Gesprächs", FIRST_SENTENCE);
    await untilCardReads(tab, "Der zweite Satz des Gesprächs", SECOND_SENTENCE);
    await startScrolling(tab, SLOW);
    await askMotion(tab, "recordTray()");
    await fastForwardUntilCardReads(tab, "Der dritte Satz beim Scrollen", THIRD_SENTENCE);
    await stopScrolling(tab);
    await askMotion(tab, `framesLater(${OBSERVED_FRAMES})`);
    assert.deepEqual(await tab.evaluate("window.trayWay"), ["The Laurel Tavern: 40 guests? Tonight?", "The Laurel Tavern: For Caesar: yes. I’ll be there at 6 pm."], "Texte im Fach der Reihe nach");
  });

  test("Nimmt die Taverne ab, während der Besucher scrollt, bleibt der Flügel stehen und schlägt erst weiter, wenn das Scrollen ruht", async (context) => {
    const tab = await openWithSteadyFrames(context, DESKTOP);
    await untilCardMoves(tab, "Vor dem Scrollen");
    await startScrolling(tab, SLOW);
    const whileDialing = await askMotion(tab, "wingPicture()");
    assert.ok((await readCard(tab)).includes(HERMES_DIALS), "Testaufbau: Hermes wählt noch");
    await untilCardReads(tab, "Die Taverne nimmt beim Scrollen ab", HERMES_TALKS);
    await assertCardStandsStill(tab, "Nach dem Wechsel ins Gespräch");
    assert.ok(await askMotion(tab, "wingPicture()") === whileDialing, "Der Flügel steht nach dem Wechsel noch so da wie beim Wählen");
    await stopScrolling(tab);
    await untilCardMoves(tab, "Nach dem Scrollen");
  });
}

async function assertWingWaitsForRest(tab, visit) {
  await startScrolling(tab, FAST);
  await untilCardReads(tab, `${visit}: Hermes wählt beim Scrollen`, HERMES_DIALS);
  await askMotion(tab, `framesLater(${OBSERVED_FRAMES})`);
  assert.equal(await askMotion(tab, "wingPlace(shownCard())"), "links", `${visit}, solange gescrollt wird: Ort des Flügels`);
  await stopScrolling(tab);
  await assertWingRests(tab, "bei der Büste", `${visit}, nach dem Scrollen`);
}

async function assertGapsOfLine(tab, expected, situation) {
  const CLOSE_ENOUGH_PX = 4;
  const isExpected = `Object.entries(${JSON.stringify(expected)}).every(([gap, px]) => Math.abs(gapsOfLine()[gap] - px) <= ${CLOSE_ENOUGH_PX})`;
  const isRight = await untilCard(tab, `${situation}: Der Strich sitzt`, isExpected).then(() => true, () => false);
  assert.ok(isRight, `${situation}: Abstände des Strichs in px, erwartet ${JSON.stringify(expected)}, gemessen ${JSON.stringify(await askMotion(tab, "gapsOfLine()"))}`);
}

function wingFollowsTheCall() {
  test("Wählt Hermes, während der Besucher noch scrollt, wartet der Flügel links und fliegt erst zur Büste, wenn das Scrollen ruht; nach der Rückkehr aus dem Senat beginnt das von vorn", async (context) => {
    const tab = await openTavern(context, { clock: EVERY_FRAME_TAKES_16_MS });
    await assertWingWaitsForRest(tab, "Beim ersten Mal");
    await visitSenateAndReturn(tab);
    await assertWingWaitsForRest(tab, "Nach der Rückkehr");
  });

  for (const [name, screen] of [["am Handy", PHONE], ["am Desktop", DESKTOP]]) {
    test(`Wer ${name} ab dem Laden der Seite ohne Pause bis zum Wählen scrollt, sieht den Flügel zur Büste fliegen, sobald das Scrollen ruht`, async (context) => {
      const tab = await openTavern(context, { screen, clock: EVERY_FRAME_TAKES_16_MS, beforeScripts: [scrollsFromLoad(FAST)] });
      await untilCard(tab, "Die Anrufkarte ist da", "Boolean(cardOfStory())");
      await askMotion(tab, "recordWingWay()");
      await untilCardReads(tab, "Hermes wählt beim Scrollen", HERMES_DIALS);
      await askMotion(tab, `framesLater(${OBSERVED_FRAMES})`);
      assert.deepEqual(await tab.evaluate("window.wingWay"), ["links"], "Weg des Flügels, solange gescrollt wird");
      await stopScrolling(tab);
      await assertWingRests(tab, "bei der Büste", "Nach dem Scrollen");
      await askMotion(tab, `framesLater(${OBSERVED_FRAMES})`);
      assert.deepEqual(await tab.evaluate("window.wingWay"), ["links", "unterwegs", "bei der Büste"], "Weg des Flügels");
    });
  }

  test("Beim Wählen und im Gespräch ist der Flügel bei der Büste, nach dem Gespräch wieder links", async (context) => {
    const tab = await openTavern(context, { clock: EVERY_FRAME_TAKES_16_MS });
    await untilCardReads(tab, "Hermes wählt", HERMES_DIALS);
    await assertWingRests(tab, "bei der Büste", "Beim Wählen");
    await fastForwardUntilCardReads(tab, "Der erste Satz des Gesprächs", FIRST_SENTENCE);
    await assertWingRests(tab, "bei der Büste", "Im Gespräch");
    await fastForwardUntilCardReads(tab, "Das Gespräch ist beendet", CALL_HAS_ENDED);
    await assertWingRests(tab, "links", "Nach dem Gespräch");
  });

  test("Der Strich der Karte endet beim Anruf kurz vor dem Flügel und liegt nach dem Gespräch mittig zwischen Flügel und Büste", async (context) => {
    const tab = await openTavern(context, { clock: EVERY_FRAME_TAKES_16_MS });
    await fastForwardUntilCardReads(tab, "Der erste Satz des Gesprächs", FIRST_SENTENCE);
    await assertWingRests(tab, "bei der Büste", "Im Gespräch");
    await assertGapsOfLine(tab, { "Rand bis Strich": 0, "Strich bis Flügel": 10 }, "Im Gespräch");
    await fastForwardUntilCardReads(tab, "Das Gespräch ist beendet", CALL_HAS_ENDED);
    await assertWingRests(tab, "links", "Nach dem Gespräch");
    await assertGapsOfLine(tab, { "Flügel bis Strich": 13, "Strich bis Büste": 13 }, "Nach dem Gespräch");
  });

  test("Mit „weniger Bewegung“ steht der Flügel nach dem Gespräch links und bewegt sich nicht", async (context) => {
    const tab = await openTavern(context, { screen: PHONE, reducedMotion: true });
    await assertCardShows(tab, onPhone(CARD.en.done), "nach dem Gespräch");
    await letStoryRun(tab);
    await untilCard(tab, "Der Flügel ist gezeichnet", "Boolean(shownCard().querySelector('canvas')) && wingIsVisible()");
    const { "Flügel": pictures } = await askMotion(tab, `differentPictures(${OBSERVED_FRAMES})`);
    assert.deepEqual({ ort: await askMotion(tab, "wingPlace(shownCard())"), ansichten: pictures }, { ort: "links", ansichten: 1 });
  });
}

describe("Anrufkarte in der Geschichte der Startseite", { skip: SKIP }, () => {
  before(async () => {
    const env = { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: GATEWAY_NAMED_IN_RENDER_YAML_CONNECT_SRC };
    site = buildSite("geschichte-anrufkarte-", "dist", { env });
    served = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, served.origin);
  });

  after(async () => {
    await browser?.stop();
    await served?.close();
    removeBuild(site?.workDir);
  });

  storyInOrder();
  resultOnPhone();
  waitingAndLanguage();
  sentenceInOtherLanguage();
  placeAndPolicy();
  ornament();
  stillWhileScrolling();
  wingFollowsTheCall();
});
