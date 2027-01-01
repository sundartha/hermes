import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { COLOR_BESIDE_PAGE, meanColorOnPage } from "./farbe-im-browser.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { CARD, CARD_OPEN, CONTACT, COPY, CROSS, ENGLISH_CARD, FOCUSED_LINK, GERMAN_CARD, WAYS_TO_CLOSE_CARD, assertDimmedOnce, openCardWith } from "./kontakt-karte-im-browser.js";
import { CLIPBOARD_ALLOWED, CLIPBOARD_REFUSED, findChrome, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const DESKTOP = Object.freeze({ width: 1440, height: 900 });
const LAPTOP = Object.freeze({ width: 1280, height: 720, browserLanguage: "de-DE" });
const PHONE = Object.freeze({ width: 320, height: 568 });
const GERMAN_PHONE = Object.freeze({ width: 402, height: 714, browserLanguage: "de-DE", touch: true });
const GERMAN = Object.freeze({ browserLanguage: "de-DE" });
const IN_THE_FOOTER = `document.querySelector('footer a[href^="mailto:"]')`;
const IN_THE_TEXT = `[...document.querySelectorAll('main a[href^="mailto:"]')].find((link) => link.checkVisibility())`;

const WHERE_CONTACT_STANDS = [
  { where: "im Fuß der Startseite", path: "/", link: IN_THE_FOOTER },
  { where: "im Fuß des Impressums", path: "/impressum", link: IN_THE_FOOTER },
  { where: "in den AGB", path: "/agb", link: IN_THE_TEXT },
  { where: "auf der Hilfeseite", path: "/support", link: IN_THE_TEXT },
];

const FOOTERS = [
  { where: "der Startseite", path: "/" },
  { where: "der AGB", path: "/agb" },
  { where: "des Impressums", path: "/impressum" },
];
const FOOTER_CLOTH = "rgb(239, 231, 216)";
const DIMMED_FOOTER_CLOTH = "rgb(100, 85, 83)";
const START_OF_PAGE = "rgb(85, 34, 46)";
const DIMMED_START_OF_PAGE = "rgb(47, 18, 26)";
const BEHIND_CLOCK_PX = 50;
const PRIVACY_IN_THE_FOOTER = `[...document.querySelectorAll("footer a")].find((link) => link.innerText.trim() === "Datenschutz")`;
const COOKIE_QUESTION_OPEN = `(${isShown})(document.querySelector("[data-consent-root]"))`;
const PAGE_END_PX = 20;
const PLACE = "({ path: location.pathname, scrolled: scrollY })";
const HEADING_AND_NEXT_TO_THE_CARD = `(() => {
  const { left, top, height } = document.querySelector("dialog[open] h2").getBoundingClientRect();
  const middle = top + height / 2;
  return { heading: { left: left + 5, top: middle }, beside: { left: 20, top: middle } };
})()`;

async function tapAt(tab, finger) {
  await tab.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [finger] });
  await tab.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function tapWithoutScrolling(tab, element) {
  const finger = await tab.evaluate(`(() => {
    const { left, top, width, height } = ${element}.getBoundingClientRect();
    return { "x": left + width / 2, "y": top + height / 2 };
  })()`);
  await tapAt(tab, finger);
}
const tapOnPrivacyNextToTheCard = (tab) => tapWithoutScrolling(tab, PRIVACY_IN_THE_FOOTER);

const { Kreuz: closeWithCross, Escape: closeWithEscape } = Object.fromEntries(WAYS_TO_CLOSE_CARD);
const WAYS_TO_CLOSE_ON_THE_PHONE = [
  { way: "dem Kreuz", close: closeWithCross },
  { way: "Escape", close: closeWithEscape },
  { way: "einem Fingertipp daneben, auch über einem Verweis", close: tapOnPrivacyNextToTheCard },
];

async function colorAcrossPage(tab, fromTopOfWindow) {
  const { scrolled, width } = await tab.evaluate("({ scrolled: scrollY, width: innerWidth })");
  return meanColorOnPage(tab, { left: 0, top: scrolled + fromTopOfWindow, width, height: BEHIND_CLOCK_PX });
}
const colorBehindTheClock = (tab) => colorAcrossPage(tab, -BEHIND_CLOCK_PX);
const colorAtTopOfWindow = (tab) => colorAcrossPage(tab, 0);

async function colorAtEndOfPage(tab) {
  const { end, width } = await tab.evaluate("({ end: document.documentElement.scrollHeight, width: innerWidth })");
  return meanColorOnPage(tab, { left: 0, top: end - PAGE_END_PX, width, height: PAGE_END_PX });
}

const openCard = (tab, link = IN_THE_FOOTER) => openCardWith(tab, "Kontakt", link);

function phoneTests(visit) {
  const atTheFooter = (path, check) =>
    visit(path, GERMAN_PHONE, async (tab) => {
      await tab.evaluate(`${IN_THE_FOOTER}.scrollIntoView({ block: "center", behavior: "instant" })`);
      await tab.until(`Unter dem Seitenende steht die Farbe des Fußes ${FOOTER_CLOTH}`, `${COLOR_BESIDE_PAGE} === "${FOOTER_CLOTH}"`);
      await tab.settle();
      await check(tab);
    });

  async function openCardAndSettle(tab) {
    await openCard(tab);
    await tab.settle();
  }

  for (const { where, path } of FOOTERS) {
    test(`Öffnet jemand am Handy die Karte im Fuß ${where}, ist auch der Teil der Seite hinter der Uhr abgedunkelt`, () =>
      atTheFooter(path, async (tab) => {
        const closed = await colorBehindTheClock(tab);
        await openCardAndSettle(tab);
        assertDimmedOnce(await colorBehindTheClock(tab), closed, "Hinter der Uhr");
      }));

    test(`Öffnet jemand am Handy die Karte im Fuß ${where}, hat die Fläche unter dem Seitenende, die Safari hinter seiner Leiste zeigt, die Farbe des abgedunkelten Fußes`, () =>
      atTheFooter(path, async (tab) => {
        await openCardAndSettle(tab);
        assert.equal(await tab.evaluate(COLOR_BESIDE_PAGE), DIMMED_FOOTER_CLOTH);
      }));
  }

  test("Bei offener Karte ist die Seite daneben genau einmal abgedunkelt", () =>
    atTheFooter("/", async (tab) => {
      const closed = await colorAtTopOfWindow(tab);
      await openCardAndSettle(tab);
      assertDimmedOnce(await colorAtTopOfWindow(tab), closed, "Neben der Karte");
    }));

  for (const { way, close } of WAYS_TO_CLOSE_ON_THE_PHONE) {
    test(`Schließt jemand am Handy die Karte mit ${way}, sieht die Seite bis hinter Uhr und Leiste wieder aus wie vorher und steht an derselben Stelle`, () =>
      atTheFooter("/agb", async (tab) => {
        const place = await tab.evaluate(PLACE);
        const closed = await colorBehindTheClock(tab);
        await openCardAndSettle(tab);
        assertDimmedOnce(await colorBehindTheClock(tab), closed, "Hinter der Uhr");
        await close(tab);
        await tab.until("Die Karte ist zu", `!(${CARD_OPEN})`);
        await tab.settle();
        assert.deepEqual(await colorBehindTheClock(tab), closed, "Farbe hinter der Uhr nach dem Schließen");
        assert.equal(await tab.evaluate(COLOR_BESIDE_PAGE), FOOTER_CLOTH, "Farbe unter dem Seitenende nach dem Schließen");
        assert.deepEqual(await tab.evaluate(PLACE), place, "Adresse und Rollstand nach dem Schließen");
      }));
  }
}

function topOfPageTests(visit) {
  async function openCardAtTopOfPage(tab) {
    await tapWithoutScrolling(tab, IN_THE_TEXT);
    await tab.until("Die Karte „Schreib uns“ ist offen", CARD_OPEN);
    await tab.settle();
    assert.equal(await tab.evaluate("scrollY"), 0, "Die Seite steht bei offener Karte nicht mehr ganz oben");
  }

  test("Öffnet jemand am Handy ganz oben auf der Hilfeseite die Karte, hat die Fläche vor dem Seitenanfang, die Safari hinter der Uhr zeigt, die Farbe der abgedunkelten Seite und nach dem Schließen wieder die alte", () =>
    visit("/support", GERMAN_PHONE, async (tab) => {
      await tab.settle();
      await openCardAtTopOfPage(tab);
      assert.equal(await tab.evaluate(COLOR_BESIDE_PAGE), DIMMED_START_OF_PAGE, "Farbe vor dem Seitenanfang bei offener Karte");
      await closeWithCross(tab);
      await tab.until("Die Karte ist zu", `!(${CARD_OPEN})`);
      await tab.settle();
      assert.equal(await tab.evaluate(COLOR_BESIDE_PAGE), START_OF_PAGE, "Farbe vor dem Seitenanfang nach dem Schließen");
    }));

  test("Öffnet jemand am Handy ganz oben auf der Hilfeseite die Karte, ist der oberste Teil der Seite genau einmal abgedunkelt", () =>
    visit("/support", GERMAN_PHONE, async (tab) => {
      await tab.settle();
      const closed = await colorAtTopOfWindow(tab);
      await openCardAtTopOfPage(tab);
      assertDimmedOnce(await colorAtTopOfWindow(tab), closed, "Oben im Fenster");
    }));
}

const SAFARI_SHOWS_FRAME_AFTER_CLOSING = `(() => {
  const close = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.close = function () {
    close.call(this);
    const opener = document.activeElement;
    opener.blur();
    opener.focus({ preventScroll: true, focusVisible: true });
  };
})()`;
const FOCUS_AND_FRAME = `(() => {
  const { outlineStyle, outlineColor } = getComputedStyle(document.activeElement);
  return { focus: ${FOCUSED_LINK}, frame: outlineStyle === "none" ? "kein Rahmen" : outlineStyle + " " + outlineColor };
})()`;

function frameAfterClosingTests(visit) {
  const tapOnLink = (tab) => tapWithoutScrolling(tab, IN_THE_TEXT);
  const clickOnLink = (tab) => tab.clickOn(CONTACT, IN_THE_TEXT);
  async function enterOnLink(tab) {
    await tab.evaluate(`${IN_THE_TEXT}.focus()`);
    await tab.press("Enter");
  }
  const tapOnCross = (tab) => tapWithoutScrolling(tab, CROSS);
  const tapBeside = (tab) => tapAt(tab, { "x": 20, "y": 20 });
  async function enterOnCross(tab) {
    await tab.press("Tab");
    await tab.until("Der Fokus steht auf dem Kreuz", `document.activeElement === ${CROSS}`);
    await tab.press("Enter");
  }

  const closing = (open, close, expected) =>
    visit("/agb", { ...GERMAN_PHONE, beforeScripts: [SAFARI_SHOWS_FRAME_AFTER_CLOSING] }, async (tab) => {
      await tab.evaluate(`${IN_THE_TEXT}.scrollIntoView({ block: "center", behavior: "instant" })`);
      await tab.settle();
      await open(tab);
      await tab.until("Die Karte „Schreib uns“ ist offen", CARD_OPEN);
      await tab.settle();
      await close(tab);
      await tab.until("Die Karte ist zu", `!(${CARD_OPEN})`);
      assert.deepEqual(await tab.evaluate(FOCUS_AND_FRAME), expected);
    });

  for (const { way, open, close } of [
    { way: "mit dem Finger öffnet und mit dem Kreuz schließt", open: tapOnLink, close: tapOnCross },
    { way: "mit dem Finger öffnet und mit einem Tipp daneben schließt", open: tapOnLink, close: tapBeside },
    { way: "mit der Maus öffnet und mit dem Kreuz schließt", open: clickOnLink, close: closeWithCross },
  ]) {
    test(`Wer die Karte in Safari ${way}, sieht danach keinen Rahmen um den Verweis, der Fokus steht trotzdem auf ihm`, () =>
      closing(open, close, { focus: "kontakt@sundartha.com", frame: "kein Rahmen" }));
  }

  for (const { way, close } of [
    { way: "Escape", close: closeWithEscape },
    { way: "Enter auf dem Kreuz", close: enterOnCross },
  ]) {
    test(`Wer die Karte mit der Tastatur öffnet und mit ${way} schließt, sieht am Rahmen, dass der Fokus wieder auf dem Verweis steht`, () =>
      closing(enterOnLink, close, { focus: "kontakt@sundartha.com", frame: "solid rgb(143, 58, 44)" }));
  }
}

describe("Kontakt: Die Karte „Schreib uns“", { skip: SKIP }, () => {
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

  async function visit(path, options, check) {
    const tab = await browser.openTab({ ...DESKTOP, reducedMotion: true, ...options });
    try {
      await tab.open(path);
      await check(tab);
    } finally {
      await tab.close();
    }
  }

  for (const { where, path, link } of WHERE_CONTACT_STANDS) {
    test(`Wer ${where} auf den Kontakt klickt, kann ohne eingerichtetes Mailprogramm schreiben: Gmail, Outlook, Mail-App oder Adresse kopieren`, () =>
      visit(path, GERMAN, async (tab) => {
        await openCard(tab, link);
        assert.deepEqual(await tab.evaluate(CARD), GERMAN_CARD);
      }));
  }

  test("Am kleinen Handy passt die Karte auf Englisch ganz ins Fenster", () =>
    visit("/impressum", PHONE, async (tab) => {
      await openCard(tab);
      assert.deepEqual(await tab.evaluate(CARD), ENGLISH_CARD);
    }));

  test("Der Knopf kopiert die Mailadresse und sagt es", () =>
    visit("/impressum", { ...GERMAN, beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
      await openCard(tab);
      await tab.clickOn("Adresse kopieren", COPY);
      await tab.until("Der Knopf meldet „Kopiert“", `${COPY}.innerText === "Kopiert"`);
      assert.deepEqual(await tab.evaluate("window.__kopiert"), [CONTACT]);
    }));

  test("Verweigert der Browser das Kopieren, ist die Mailadresse markiert", () =>
    visit("/impressum", { ...GERMAN, beforeScripts: [CLIPBOARD_REFUSED] }, async (tab) => {
      await openCard(tab);
      await tab.clickOn("Adresse kopieren", COPY);
      await tab.until("Der Knopf meldet „Markiert: jetzt kopieren“", `${COPY}.innerText === "Markiert: jetzt kopieren"`);
      assert.equal(await tab.evaluate("String(getSelection())"), CONTACT);
    }));

  test("Escape, das Kreuz und ein Klick daneben schließen die Karte, der Fokus steht wieder auf „Kontakt“", () =>
    visit("/impressum", GERMAN, async (tab) => {
      for (const [way, close] of WAYS_TO_CLOSE_CARD) {
        await openCard(tab);
        await close(tab);
        await tab.until(`${way}: Die Karte ist zu`, `!(${CARD_OPEN})`);
        assert.equal(await tab.evaluate(FOCUSED_LINK), "Kontakt", `${way}: Der Fokus ist verloren`);
      }
    }));

  test("Setzt der Browser beim Anklicken keinen Fokus auf den Verweis (Safari), steht er nach dem Schließen trotzdem auf „Kontakt“", () =>
    visit("/impressum", GERMAN, async (tab) => {
      await tab.evaluate(`${IN_THE_FOOTER}.click()`);
      await tab.until("Die Karte „Schreib uns“ ist offen", CARD_OPEN);
      await tab.press("Escape");
      await tab.until("Die Karte ist zu", `!(${CARD_OPEN})`);
      assert.equal(await tab.evaluate(FOCUSED_LINK), "Kontakt");
    }));

  test("Wer am Rechner Text in der Karte markiert und erst daneben loslässt, behält die Karte, und erst ein Klick daneben schließt sie", () =>
    visit("/impressum", GERMAN, async (tab) => {
      await openCard(tab);
      await tab.settle();
      const { heading, beside } = await tab.evaluate(HEADING_AND_NEXT_TO_THE_CARD);
      await tab.drag(heading, beside);
      await tab.settle();
      assert.equal(await tab.evaluate(CARD_OPEN), true, "Die Karte ist beim Markieren zugegangen");
      await tab.clickAt(beside.left, beside.top);
      await tab.until("Die Karte ist zu", `!(${CARD_OPEN})`);
    }));

  test("Öffnet jemand am Laptop beim ersten Besuch der AGB, noch mit offener Cookie-Frage, die Karte im Fuß, ist die Seite bis zum untersten Rand abgedunkelt", () =>
    visit("/agb", LAPTOP, async (tab) => {
      await tab.until("Die Cookie-Frage ist offen", COOKIE_QUESTION_OPEN);
      await tab.evaluate('scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })');
      await tab.settle();
      const closed = await colorAtEndOfPage(tab);
      await openCard(tab);
      await tab.settle();
      assertDimmedOnce(await colorAtEndOfPage(tab), closed, "Am untersten Rand der Seite");
    }));

  phoneTests(visit);
  topOfPageTests(visit);
  frameAfterClosingTests(visit);
});
