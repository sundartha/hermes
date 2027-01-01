import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { CARD, CARD_OPEN, CONTACT, COPY, ENGLISH_CARD, FOCUSED_LINK, GERMAN_CARD, openCardWith } from "./kontakt-karte-im-browser.js";
import { CLIPBOARD_ALLOWED, isShown, shownText } from "./neue-seite-im-browser.js";
import { HIDEABLE_TAB, LEAVE_TAB, RETURN_TO_TAB, SKIP, clickLanguage, openWithNumber, startAccountSite, stopAccountSite, withTab } from "./neuer-kundenbereich-im-browser.js";

const THREE_SECONDS_MS = 3000;
const FIVE_SECONDS_MS = 5000;
const ROUNDING_PX = 1;
const HALF = 2;
const DESKTOP = Object.freeze({ width: 1440, height: 900 });
const WIDTH_PX = Object.freeze({
  narrowPhone: 330,
  addressAloneInChromium: 345,
  smallPhone: 360,
  phone: 375,
  addressAloneInSafari: 402,
  largePhone: 430,
  desktop: 1440,
});
const TALL_WINDOW_PX = 900;
const MIN_WORDS_IN_LAST_LINE = 2;
const PHONE = Object.freeze({ width: 402, height: 714 });
const SMALL_PHONE = Object.freeze({ width: 360, height: 640 });
const SMALL_PHONE_LANDSCAPE = Object.freeze({ width: 640, height: 360 });

const GERMAN = Object.freeze({
  lang: "de",
  contact: "Kontakt",
  mailApp: "Mail-App",
  card: GERMAN_CARD,
  hint: "Nichts passiert? Dann ist in deinen Ein\u00adstel\u00adlun\u00adgen noch keine Mail\u2011App als Standard fest\u00adge\u00adlegt. Nimm gern Gmail oder Outlook, oder kopier einfach unsere Mail\u2011Adresse.",
});
const ENGLISH = Object.freeze({
  lang: "en",
  contact: "Contact",
  mailApp: "Mail app",
  card: ENGLISH_CARD,
  hint: "Nothing opened? Then no default mail app is set in your settings. You’re welcome to use Gmail or Outlook, or simply copy our email address.",
});
const LANGUAGES = [GERMAN, ENGLISH];
const NO_HINT = "kein Hinweis";

const IN_THE_FOOTER = `document.querySelector('footer a[href^="mailto:"]')`;
const OPEN_CARD = `${COPY}.closest("dialog")`;
const MAIL_APP = `${OPEN_CARD}.querySelector('a[href^="mailto:"]')`;
const HINT_ELEMENT = `(() => {
  const isShown = ${isShown};
  const shownText = ${shownText};
  const wordings = ${JSON.stringify(LANGUAGES.map(({ hint }) => hint))};
  return [...${OPEN_CARD}.querySelectorAll("*")].find((element) => isShown(element) && wordings.includes(shownText(element)));
})()`;
const HINT = `(() => {
  const hint = ${HINT_ELEMENT};
  return hint ? (${shownText})(hint) : ${JSON.stringify(NO_HINT)};
})()`;

function cutOffPx(element) {
  const { top, bottom } = element.getBoundingClientRect();
  const frames = [{ top: 0, bottom: innerHeight }];
  for (let around = element.parentElement; around; around = around.parentElement) {
    if (getComputedStyle(around).overflowY !== "visible") frames.push(around.getBoundingClientRect());
  }
  return Math.max(0, ...frames.flatMap((frame) => [frame.top - top, bottom - frame.bottom]));
}

function wordsInLastLine(element) {
  const [text] = element.childNodes;
  const range = document.createRange();
  const lines = [...text.data.matchAll(/\S+/g)].map(({ 0: word, index }) => {
    range.setStart(text, index);
    range.setEnd(text, index + word.length);
    return Math.round(range.getBoundingClientRect().top);
  });
  return lines.filter((line) => line === lines.at(-1)).length;
}

function linesOfWord(element, word) {
  const [text] = element.childNodes;
  const range = document.createRange();
  range.setStart(text, text.data.indexOf(word));
  range.setEnd(text, text.data.indexOf(word) + word.length);
  return new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size;
}

function gapAtRightEdgePx(element) {
  const range = document.createRange();
  range.selectNodeContents(element);
  const edge = element.getBoundingClientRect().right;
  const fullLines = [...range.getClientRects()].slice(0, -1);
  return Math.max(...fullLines.map(({ right }) => edge - right));
}

const LOSE_FOCUS = `dispatchEvent(new Event("blur"))`;
const REGAIN_FOCUS = `dispatchEvent(new Event("focus"))`;
const PROGRAM_OPENS = [
  { what: "verliert die Seite dabei den Fokus", leave: LOSE_FOCUS, comeBack: REGAIN_FOCUS },
  { what: "verdeckt es die Seite", leave: LEAVE_TAB, comeBack: RETURN_TO_TAB },
];

const openSubpage = (tab) => tab.open("/impressum");
const PLACES = [
  { where: "auf der Startseite", open: (tab) => tab.open("/"), link: "Kontakt" },
  { where: "auf einer Unterseite", open: openSubpage, link: "Kontakt" },
  { where: "im Kundenbereich", open: openWithNumber, link: "Hilfe" },
];

function withCard({ language = GERMAN, open = openSubpage, link = language.contact, ...options }, check) {
  return withTab({ size: DESKTOP, lang: language.lang, testuhr: true, ...options }, async (tab) => {
    await open(tab);
    await openCardWith(tab, link, IN_THE_FOOTER);
    await check(tab);
  });
}

const clickMailApp = (tab, { mailApp } = GERMAN) => tab.clickOn(mailApp, MAIL_APP);

async function clickMailAppWithoutScrolling(tab) {
  const { left, top, width, height } = await tab.evaluate(`${MAIL_APP}.getBoundingClientRect().toJSON()`);
  await tab.clickAt(left + width / HALF, top + height / HALF);
}

async function closeCard(tab) {
  await tab.press("Escape");
  await tab.until("Die Karte ist zu", `!(${CARD_OPEN})`);
}

async function assertHint(tab, expected, message) {
  assert.equal(await tab.evaluate(HINT), expected, message);
}

function nothingOpens() {
  for (const { where, open, link } of PLACES) {
    test(`Geht ${where} nach dem Klick auf „Mail-App“ nichts auf, sagt die Karte es nach spätestens drei Sekunden und bietet Gmail, Outlook und „Adresse kopieren“ weiter an`, () =>
      withCard({ open, link }, async (tab) => {
        await clickMailApp(tab);
        await uhrVorstellen(tab, THREE_SECONDS_MS);
        await assertHint(tab, GERMAN.hint);
        assert.deepEqual(await tab.evaluate(CARD), GERMAN_CARD);
      }));
  }

  for (const language of LANGUAGES) {
    test(`Bildschirmleser lesen den Hinweis in der angezeigten Sprache (${language.lang}) als Statusmeldung vor, und der Fokus bleibt auf „${language.mailApp}“`, () =>
      withCard({ language }, async (tab) => {
        const rolesBefore = (await tab.readAloud(OPEN_CARD)).map(({ role }) => role);
        assert.ok(rolesBefore.includes("status"), `Der Statusbereich muss schon vor dem Hinweis da sein, sonst bleibt er oft stumm. Vorgelesen werden nur: ${rolesBefore.join(", ")}`);
        await clickMailApp(tab, language);
        await uhrVorstellen(tab, THREE_SECONDS_MS);
        await assertHint(tab, language.hint);
        const spoken = await tab.readAloud(HINT_ELEMENT);
        assert.equal(spoken[0].role, "status");
        assert.ok(spoken.some(({ name }) => name.replace(/\s+/g, " ") === language.hint), `Vorgelesen wird: ${JSON.stringify(spoken)}`);
        assert.equal(await tab.evaluate(FOCUSED_LINK), language.mailApp);
      }));
  }

  test("Geht erst beim zweiten Klick auf „Mail-App“ nichts auf, erscheint der Hinweis dann", () =>
    withCard({}, async (tab) => {
      await clickMailApp(tab);
      await tab.evaluate(`dispatchEvent(new Event("blur"))`);
      await tab.evaluate(`dispatchEvent(new Event("focus"))`);
      await clickMailApp(tab);
      await uhrVorstellen(tab, THREE_SECONDS_MS);
      await assertHint(tab, GERMAN.hint);
    }));
}

async function showHint(tab, language) {
  await clickMailApp(tab, language);
  await uhrVorstellen(tab, THREE_SECONDS_MS);
  await assertHint(tab, language.hint);
}

async function measureAtWidth(tab, width, measure) {
  await tab.resize({ width, height: TALL_WINDOW_PX });
  return tab.evaluate(`(${measure})(${HINT_ELEMENT})`);
}

const LINES_WITHOUT_HYPHEN = [
  { language: GERMAN, widths: [WIDTH_PX.phone, WIDTH_PX.desktop] },
  { language: ENGLISH, widths: [WIDTH_PX.largePhone, WIDTH_PX.desktop] },
];
const LAST_LINE = [
  { language: GERMAN, widths: [WIDTH_PX.addressAloneInChromium, WIDTH_PX.phone, WIDTH_PX.addressAloneInSafari, WIDTH_PX.desktop] },
  { language: ENGLISH, widths: [WIDTH_PX.smallPhone, WIDTH_PX.largePhone, WIDTH_PX.desktop] },
];
const UNBROKEN_WORDS = ["Mail\u2011App", "Outlook"];

function typesetting() {
  for (const { language, widths } of LINES_WITHOUT_HYPHEN) {
    test(`Der Hinweis (${language.lang}) steht am Handy und am Computer in Blocksatz und reicht bis zum rechten Rand`, () =>
      withCard({ language }, async (tab) => {
        await showHint(tab, language);
        for (const width of widths) {
          const gap = await measureAtWidth(tab, width, gapAtRightEdgePx);
          assert.ok(gap <= ROUNDING_PX, `Bei ${width} px (${language.lang}) bleiben rechts ${gap} px frei, erlaubt ist höchstens ${ROUNDING_PX} px`);
        }
      }));
  }

  for (const { language, widths } of LAST_LINE) {
    test(`In der letzten Zeile des Hinweises (${language.lang}) steht am Handy und am Computer nie ein Wort allein`, () =>
      withCard({ language }, async (tab) => {
        await showHint(tab, language);
        for (const width of widths) {
          const words = await measureAtWidth(tab, width, wordsInLastLine);
          assert.ok(words >= MIN_WORDS_IN_LAST_LINE, `Bei ${width} px (${language.lang}) steht in der letzten Zeile ${words} Wort, erwartet sind mindestens ${MIN_WORDS_IN_LAST_LINE}`);
        }
      }));
  }

  test("Am schmalen Handy stehen „Mail‑App“ und „Outlook“ im Hinweis ungetrennt in einer Zeile", () =>
    withCard({}, async (tab) => {
      await showHint(tab, GERMAN);
      for (const word of UNBROKEN_WORDS) {
        const lines = await measureAtWidth(tab, WIDTH_PX.narrowPhone, `(hint) => (${linesOfWord})(hint, ${JSON.stringify(word)})`);
        assert.equal(lines, 1, `Bei ${WIDTH_PX.narrowPhone} px verteilt sich „${word}“ auf ${lines} Zeilen, erwartet ist 1`);
      }
    }));
}

function programOpens() {
  for (const { what, leave, comeBack } of PROGRAM_OPENS) {
    test(`Geht ein Mailprogramm auf und ${what}, erscheint kein Hinweis, auch nicht nach der Rückkehr`, () =>
      withCard({ beforeScripts: [HIDEABLE_TAB] }, async (tab) => {
        await clickMailApp(tab);
        await tab.evaluate(leave);
        await uhrVorstellen(tab, FIVE_SECONDS_MS);
        await assertHint(tab, NO_HINT, "Der Hinweis steht da, während das Mailprogramm offen ist");
        await tab.evaluate(comeBack);
        await uhrVorstellen(tab, FIVE_SECONDS_MS);
        await assertHint(tab, NO_HINT, "Der Hinweis steht nach der Rückkehr da");
      }));
  }

  test("Klickt jemand ungeduldig zweimal auf „Mail-App“ und dann geht das Mailprogramm auf, erscheint kein Hinweis", () =>
    withCard({}, async (tab) => {
      await clickMailApp(tab);
      await clickMailApp(tab);
      await tab.evaluate(`dispatchEvent(new Event("blur"))`);
      await uhrVorstellen(tab, FIVE_SECONDS_MS);
      await assertHint(tab, NO_HINT);
    }));
}

function browserMessageOnPhone() {
  const onPhone = { size: PHONE, touch: true, beforeScripts: [HIDEABLE_TAB] };

  test("Zeigt der Browser am Handy nach dem Tippen auf „Mail-App“ eine eigene Meldung, steht der Hinweis nach dem Schließen der Meldung trotzdem da", () =>
    withCard(onPhone, async (tab) => {
      await clickMailApp(tab);
      await tab.evaluate(LOSE_FOCUS);
      await uhrVorstellen(tab, FIVE_SECONDS_MS);
      await tab.evaluate(REGAIN_FOCUS);
      await uhrVorstellen(tab, THREE_SECONDS_MS);
      await assertHint(tab, GERMAN.hint, "Die Meldung des Browsers ist zu, aber der Hinweis fehlt");
    }));

  test("Geht am Handy nach dem Tippen auf „Mail-App“ ein Mailprogramm auf, erscheint kein Hinweis, auch nicht nach der Rückkehr", () =>
    withCard(onPhone, async (tab) => {
      await clickMailApp(tab);
      await tab.evaluate(LOSE_FOCUS);
      await tab.evaluate(LEAVE_TAB);
      await uhrVorstellen(tab, FIVE_SECONDS_MS);
      await assertHint(tab, NO_HINT, "Der Hinweis steht da, während das Mailprogramm offen ist");
      await tab.evaluate(RETURN_TO_TAB);
      await tab.evaluate(REGAIN_FOCUS);
      await uhrVorstellen(tab, FIVE_SECONDS_MS);
      await assertHint(tab, NO_HINT, "Der Hinweis steht nach der Rückkehr da");
    }));

  test("Bestätigt jemand am Handy die Rückfrage des Browsers erst nach drei Sekunden und dann geht das Mailprogramm auf, steht nach der Rückkehr kein Hinweis da", () =>
    withCard(onPhone, async (tab) => {
      await clickMailApp(tab);
      await tab.evaluate(LOSE_FOCUS);
      await uhrVorstellen(tab, THREE_SECONDS_MS);
      await tab.evaluate(REGAIN_FOCUS);
      await tab.evaluate(LEAVE_TAB);
      await uhrVorstellen(tab, FIVE_SECONDS_MS);
      await tab.evaluate(RETURN_TO_TAB);
      await uhrVorstellen(tab, FIVE_SECONDS_MS);
      await assertHint(tab, NO_HINT, "Der Hinweis steht nach der Rückkehr da");
    }));
}

function cardIsClosed() {
  test("Wer die Karte mit dem Hinweis schließt und wieder öffnet, sieht ihn nicht mehr", () =>
    withCard({}, async (tab) => {
      await clickMailApp(tab);
      await uhrVorstellen(tab, THREE_SECONDS_MS);
      await assertHint(tab, GERMAN.hint);
      await closeCard(tab);
      await openCardWith(tab, "Kontakt", IN_THE_FOOTER);
      await assertHint(tab, NO_HINT);
    }));

  test("Wer die Karte mit dem Hinweis schließt und die Sprache wechselt, sieht ihn beim nächsten Öffnen nicht mehr", () =>
    withCard({}, async (tab) => {
      await clickMailApp(tab);
      await uhrVorstellen(tab, THREE_SECONDS_MS);
      await assertHint(tab, GERMAN.hint);
      await closeCard(tab);
      assert.equal(await tab.evaluate(clickLanguage("EN")), true, "Im Fuß fehlt der Knopf „EN“");
      await openCardWith(tab, "Contact", IN_THE_FOOTER);
      assert.deepEqual(await tab.evaluate(CARD), ENGLISH_CARD);
      await assertHint(tab, NO_HINT);
    }));

  test("Wer die Karte gleich nach dem Klick auf „Mail-App“ schließt und wieder öffnet, bekommt keinen Hinweis nachgereicht", () =>
    withCard({}, async (tab) => {
      await clickMailApp(tab);
      await closeCard(tab);
      await openCardWith(tab, "Kontakt", IN_THE_FOOTER);
      await uhrVorstellen(tab, FIVE_SECONDS_MS);
      await assertHint(tab, NO_HINT);
    }));
}

function smallWindows() {
  for (const language of LANGUAGES) {
    test(`Am kleinen Handy (360 × 640, ${language.lang}) passt die Karte mit dem Hinweis ganz ins Fenster`, () =>
      withCard({ language, size: SMALL_PHONE }, async (tab) => {
        await clickMailApp(tab, language);
        await uhrVorstellen(tab, THREE_SECONDS_MS);
        await assertHint(tab, language.hint);
        assert.deepEqual(await tab.evaluate(CARD), language.card);
        assert.equal(await tab.evaluate(`(${cutOffPx})(${HINT_ELEMENT})`), 0, "So viele Pixel des Hinweises sind abgeschnitten");
      }));

    test(`Am quer gehaltenen Handy (640 × 360, ${language.lang}) ist der Hinweis ohne Rollen zu lesen, und die Adresse lässt sich danach kopieren`, () =>
      withCard({ language, size: SMALL_PHONE_LANDSCAPE, beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
        await clickMailAppWithoutScrolling(tab);
        await uhrVorstellen(tab, THREE_SECONDS_MS);
        await assertHint(tab, language.hint);
        const cutOff = await tab.evaluate(`(${cutOffPx})(${HINT_ELEMENT})`);
        assert.ok(cutOff <= ROUNDING_PX, `Vom Hinweis sind ${cutOff} px abgeschnitten, erlaubt ist höchstens ${ROUNDING_PX} px`);
        await tab.clickOn(language.card.copy, COPY);
        assert.deepEqual(await tab.evaluate("window.__kopiert"), [CONTACT]);
      }));
  }
}

describe("Kontakt: „Mail-App“ auf der Karte „Schreib uns“", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  nothingOpens();
  typesetting();
  programOpens();
  browserMessageOnPhone();
  cardIsClosed();
  smallWindows();
});
