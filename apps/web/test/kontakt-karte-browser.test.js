import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { CLIPBOARD_ALLOWED, CLIPBOARD_REFUSED, findChrome, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const DESKTOP = Object.freeze({ width: 1440, height: 900 });
const PHONE = Object.freeze({ width: 320, height: 568 });
const GERMAN_PHONE = Object.freeze({ width: 402, height: 714, browserLanguage: "de-DE", touch: true });
const GERMAN = Object.freeze({ browserLanguage: "de-DE" });
const NEXT_TO_THE_CARD = 20;
const CONTACT = "kontakt@sundartha.com";
const GMAIL = "https://mail.google.com/mail/?view=cm&fs=1&to=kontakt@sundartha.com";
const OUTLOOK = "https://outlook.live.com/mail/0/deeplink/compose?to=kontakt@sundartha.com";
const MAIL_APP = "mailto:kontakt@sundartha.com";
const IN_THE_FOOTER = `document.querySelector('footer a[href^="mailto:"]')`;
const IN_THE_TEXT = `[...document.querySelectorAll('main a[href^="mailto:"]')].find((link) => link.checkVisibility())`;

const CARD = `(() => {
  const shownText = ${shownText};
  const card = document.querySelector("dialog[open]");
  if (!card) return null;
  const inWindow = (element) => {
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight;
  };
  return {
    heading: shownText(card.querySelector("h2")),
    ways: [...card.querySelectorAll("a")].map((link) => [shownText(link), link.href]),
    address: shownText(card.querySelector("b")),
    copy: shownText(card.querySelector("b + button")),
    allInWindow: [...card.querySelectorAll("h2, a, b, button")].every(inWindow),
  };
})()`;
const CARD_OPEN = `${CARD} !== null`;
const COPY = `document.querySelector("dialog[open] b + button")`;

const GERMAN_CARD = {
  heading: "Schreib uns. Wir lesen es.",
  ways: [["Gmail", GMAIL], ["Outlook", OUTLOOK], ["Mail-App", MAIL_APP]],
  address: CONTACT,
  copy: "Adresse kopieren",
  allInWindow: true,
};
const ENGLISH_CARD = {
  heading: "Write to us. We’ll read it.",
  ways: [["Gmail", GMAIL], ["Outlook", OUTLOOK], ["Mail app", MAIL_APP]],
  address: CONTACT,
  copy: "Copy address",
  allInWindow: true,
};

const WHERE_CONTACT_STANDS = [
  { where: "im Fuß der Startseite", path: "/", link: IN_THE_FOOTER },
  { where: "im Fuß des Impressums", path: "/impressum", link: IN_THE_FOOTER },
  { where: "in den AGB", path: "/agb", link: IN_THE_TEXT },
  { where: "auf der Hilfeseite", path: "/support", link: IN_THE_TEXT },
];

const BESIDE_PAGE = "getComputedStyle(document.body).backgroundColor";
const DIMMED_BURGUNDY = "rgb(47, 18, 26)";
const BURGUNDY = "rgb(85, 34, 46)";
const FOOTER_CREAM = "rgb(239, 231, 216)";

const OPENED_ON_THE_PHONE = [
  { where: "im Fuß der Startseite", path: "/", link: IN_THE_FOOTER },
  { where: "im Fuß der AGB", path: "/agb", link: IN_THE_FOOTER },
  { where: "im Fuß des Impressums", path: "/impressum", link: IN_THE_FOOTER },
  { where: "im Text der AGB", path: "/agb", link: IN_THE_TEXT },
];

const closeWithCross = (tab) => tab.clickOn("Schließen", `document.querySelector('dialog[open] [aria-label="Schließen"]')`);

async function tapNextToTheCard(tab) {
  await tab.settle();
  await tab.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ "x": NEXT_TO_THE_CARD, "y": NEXT_TO_THE_CARD }] });
  await tab.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

const CLOSED_ON_THE_PHONE = [
  { way: "dem Kreuz", where: "im Fuß", link: IN_THE_FOOTER, close: closeWithCross, before: FOOTER_CREAM },
  { way: "Escape", where: "im Fuß", link: IN_THE_FOOTER, close: (tab) => tab.press("Escape"), before: FOOTER_CREAM },
  { way: "einem Fingertipp daneben", where: "im Fuß", link: IN_THE_FOOTER, close: tapNextToTheCard, before: FOOTER_CREAM },
  { way: "einem Fingertipp daneben", where: "im Text", link: IN_THE_TEXT, close: tapNextToTheCard, before: BURGUNDY },
];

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

  async function openCard(tab, link = IN_THE_FOOTER) {
    await tab.clickOn("Kontakt", link);
    await tab.until("Die Karte „Schreib uns“ ist offen", CARD_OPEN);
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
      const ways = {
        Escape: () => tab.press("Escape"),
        Kreuz: () => closeWithCross(tab),
        daneben: () => tab.clickAt(NEXT_TO_THE_CARD, NEXT_TO_THE_CARD),
      };
      for (const [way, close] of Object.entries(ways)) {
        await openCard(tab);
        await close();
        await tab.until(`${way}: Die Karte ist zu`, `!(${CARD_OPEN})`);
        assert.equal(await tab.evaluate("document.activeElement.innerText"), "Kontakt", `${way}: Der Fokus ist verloren`);
      }
    }));

  for (const { where, path, link } of OPENED_ON_THE_PHONE) {
    test(`Wer am Handy ${where} auf „Kontakt“ tippt, sieht auch die Fläche neben der Seite abgedunkelt, die Safari hinter der Uhr zeigt`, () =>
      visit(path, GERMAN_PHONE, async (tab) => {
        await openCard(tab, link);
        await tab.settle();
        assert.equal(await tab.evaluate(BESIDE_PAGE), DIMMED_BURGUNDY);
      }));
  }

  for (const { way, where, link, close, before: colorBefore } of CLOSED_ON_THE_PHONE) {
    test(`Wer die Karte am Handy ${where} der AGB öffnet und mit ${way} schließt, sieht neben der Seite wieder die Farbe von vorher`, () =>
      visit("/agb", GERMAN_PHONE, async (tab) => {
        await openCard(tab, link);
        await tab.settle();
        assert.equal(await tab.evaluate(BESIDE_PAGE), DIMMED_BURGUNDY, "Bei offener Karte");
        await close(tab);
        await tab.until("Die Karte ist zu", `!(${CARD_OPEN})`);
        await tab.settle();
        assert.equal(await tab.evaluate(BESIDE_PAGE), colorBefore, "Nach dem Schließen");
      }));
  }
});
