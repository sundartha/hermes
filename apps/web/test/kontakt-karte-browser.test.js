import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { CARD, CARD_OPEN, CONTACT, COPY, ENGLISH_CARD, FOCUSED_LINK, GERMAN_CARD, WAYS_TO_CLOSE_CARD, openCardWith } from "./kontakt-karte-im-browser.js";
import { CLIPBOARD_ALLOWED, CLIPBOARD_REFUSED, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const DESKTOP = Object.freeze({ width: 1440, height: 900 });
const PHONE = Object.freeze({ width: 320, height: 568 });
const GERMAN = Object.freeze({ browserLanguage: "de-DE" });
const IN_THE_FOOTER = `document.querySelector('footer a[href^="mailto:"]')`;
const IN_THE_TEXT = `[...document.querySelectorAll('main a[href^="mailto:"]')].find((link) => link.checkVisibility())`;

const WHERE_CONTACT_STANDS = [
  { where: "im Fuß der Startseite", path: "/", link: IN_THE_FOOTER },
  { where: "im Fuß des Impressums", path: "/impressum", link: IN_THE_FOOTER },
  { where: "in den AGB", path: "/agb", link: IN_THE_TEXT },
  { where: "auf der Hilfeseite", path: "/support", link: IN_THE_TEXT },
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

  const openCard = (tab, link = IN_THE_FOOTER) => openCardWith(tab, "Kontakt", link);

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
});
