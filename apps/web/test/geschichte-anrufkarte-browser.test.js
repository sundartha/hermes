import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { WIDGET_SCHLUESSEL } from "../../../src/ui/widgets/gemeinsam/woerterbuch.ts";
import {
  askCard, askMotion, assertCardShows, cardExpression, DESKTOP, EVERY_FRAME_TAKES_16_MS, goToScene, letStoryRun, PHONE, readCard, rewindStory, SENATE, shownCard, STORY_CLOCK, TAVERN,
  fastForwardUntilCardReads, untilCard, untilCardReads, whatCoversOnCard, whenCardRests,
} from "./anrufkarte-im-browser.js";
import { sharedPages } from "./gemeinsame-seite.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { chooseLanguage, HALF } from "./startseite-im-browser.js";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const SMALL_PHONE = Object.freeze({ ...PHONE, width: 320, height: 568 });
const HALF_WINDOW = Object.freeze({ width: 740, height: 990 });
const TABLET = Object.freeze({ width: 820, height: 1180 });
const BROWSER_LANGUAGE = Object.freeze({ en: "en-US", de: "de-DE" });
const SPEECH = `document.querySelector('[data-geschichte] [data-blase="c1"]')`;
const NEXT_STOP = "In the Senate";
const WALK_STEPS = 15;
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

const [FIRST_SENTENCE] = CARD.en.inTray.first;
const [, SECOND_SENTENCE] = CARD.en.inTray.second;
const [, SECOND_SENTENCE_IN_GERMAN] = CARD.de.inTray.second;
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

const TWO_FRAMES_LATER = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))).then(() => null)";

async function placeOnScreen() {
  await whenCardRests();
  const { left, top, right, bottom } = shownCard().getBoundingClientRect();
  return { outside: { "links": Math.min(0, left), "oben": Math.min(0, top), "rechts": Math.max(0, right - innerWidth), "unten": Math.max(0, bottom - innerHeight) } };
}

async function placeOfCancelButton() {
  await whenCardRests();
  return shownCard().querySelector("[data-cancel]").getBoundingClientRect().toJSON();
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

async function openHome({ lang = "en", clock = STORY_CLOCK, ...options }) {
  const tab = await browser.openTab({ browserLanguage: BROWSER_LANGUAGE[lang], beforeScripts: [clock], ...options });
  await tab.open("/");
  return tab;
}

async function openTavern(context, { screen = DESKTOP, ...options } = {}) {
  const tab = await openHome({ ...screen, ...options });
  context.after(() => tab.close());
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

function languageSwitch() {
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

function readingWhileHermesDials() {
  const { onShared, describePages } = sharedPages(openHome);

  function whileDialing(name, screen, check) {
    onShared(name, screen, async (tab) => {
      await rewindStory(tab);
      await goToScene(tab, TAVERN);
      await assertCardShows(tab, screen === PHONE ? onPhone(CARD.en.dialing) : CARD.en.dialing, "beim Wählen");
      await check(tab);
    });
  }

  whileDialing("Ein Vorleseprogramm liest von der Karte nichts vor", DESKTOP, async (tab) => {
    assert.deepEqual(await tab.readAloud(cardExpression), []);
  });

  for (const screen of [PHONE, TABLET, DESKTOP]) {
    whileDialing(`Die Karte liegt bei ${screen.width} px Breite ganz im Bild, ohne waagrechten Überlauf, Skriptfehler oder Verstoß gegen die Inhaltsrichtlinie`, screen, async (tab) => {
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

  describePages();
}

function ornament() {
  test("Mit Tab springt der Fokus vom Knopf „Skip“ über die Karte hinweg zum nächsten Halt der Geschichte", async (context) => {
    const tab = await openTavern(context);
    await assertCardShows(tab, CARD.en.dialing, "beim Wählen");
    assert.ok(await askCard(tab, "focusSkipButtonBeforeCard()", [focusSkipButtonBeforeCard]), "Testaufbau: „Skip“ hat den Fokus");
    await tab.press("Tab");
    assert.equal(await tab.evaluate(`document.activeElement.getAttribute("aria-label")`), NEXT_STOP, "Hier steht der Fokus nach Tab");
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
}

function wingWithReducedMotion() {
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
    site = builtSite();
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
  languageSwitch();
  sentenceInOtherLanguage();
  readingWhileHermesDials();
  ornament();
  wingWithReducedMotion();
});
