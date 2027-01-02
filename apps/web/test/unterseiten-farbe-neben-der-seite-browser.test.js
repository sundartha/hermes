import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { COLOR_BESIDE_PAGE, meanColorOnPage } from "./farbe-im-browser.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { CARD_OPEN, openCardWith } from "./kontakt-karte-im-browser.js";
import { AA_NORMAL_TEXT, contrastOf, RATIO_DECIMALS } from "./kontrast.js";
import { clickByText, findChrome, isShown, serveSite, startBrowser, statusExpectedAt, UNKNOWN_ADDRESS } from "./neue-seite-im-browser.js";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const PHONE = Object.freeze({ width: 402, height: 714, browserLanguage: "de-DE", touch: true });
const PHONE_BARELY_SHORTER_THAN_UNKNOWN_ADDRESS = Object.freeze({ ...PHONE, height: 879 });
const DESKTOP_TALLER_THAN_UNKNOWN_ADDRESS = Object.freeze({ width: 1440, height: 1100, browserLanguage: "de-DE" });

const AUBERGINE = "rgb(85, 34, 46)";
const GRAINED_AUBERGINE = "rgb(76, 30, 41)";
const FOOTER_CLOTH = "rgb(239, 231, 216)";
const DIMMED_FOOTER_CLOTH = "rgb(100, 85, 83)";

const SUBPAGES = [
  { where: "der Hilfeseite", path: "/support" },
  { where: "der Seite zum Kündigen", path: "/kuendigen" },
  { where: "der Seite zum Widerruf", path: "/widerruf" },
  { where: "der Seite zum Zurücknehmen des Widerrufs", path: "/widerruf/rueckgaengig" },
  { where: "der Seite für unbekannte Adressen", path: UNKNOWN_ADDRESS },
];
const MINUTE_USAGE = { where: "der Seite zum Minutenverbrauch", path: "/minutenverbrauch" };

const LEGAL_PAGES = [
  { where: "dem Impressum", path: "/impressum" },
  { where: "dem Datenschutz", path: "/datenschutz" },
  { where: "den AGB", path: "/agb" },
];

const CONTACT_IN_THE_FOOTER = `document.querySelector('footer a[href^="mailto:"]')`;
const END_OF_PAGE = "document.documentElement.scrollHeight";
const START_OF_PAGE = "0";
const WHOLE_PAGE_IN_WINDOW = "document.documentElement.scrollHeight <= innerHeight";
const SCROLLABLE_PX = "document.documentElement.scrollHeight - innerHeight";
const BARELY_SCROLLABLE_PX = 40;
const NECESSARY_ONLY = "Nur notwendige";
const COOKIE_QUESTION_GONE = `!(${isShown})(document.querySelector("[data-consent-root]"))`;
const SIGN_IN_COLOR = `getComputedStyle([...document.querySelectorAll("header a")].find((link) => link.innerText.trim() === "Anmelden")).color`;
const EMPTY_PART_OF_THE_HEADER = Object.freeze({ left: 600, top: 5, width: 300, height: 40 });
const BETWEEN_LOGO_AND_SIGN_IN = `(() => {
  const links = [...document.querySelectorAll("header a")].filter((link) => link.checkVisibility());
  const logo = links[0].getBoundingClientRect();
  const signIn = links.find((link) => link.innerText.trim() === "Anmelden").getBoundingClientRect();
  return { left: logo.right, top: 0, width: signIn.left - logo.right, height: signIn.bottom };
})()`;
const LARGEST_COLOR_STEP = 3;

const HEX_RADIX = 16;
const HEX_DIGITS = 2;
const channelsOf = (color) => color.match(/\d+/g).map(Number);
const hexOf = (channels) => `#${channels.map((value) => value.toString(HEX_RADIX).padStart(HEX_DIGITS, "0")).join("")}`;

async function scrollTo(tab, place) {
  await tab.evaluate(`scrollTo({ top: ${place}, behavior: "instant" })`);
  await tab.settle();
}

function assertSameColor(actual, expected, message) {
  const step = Math.max(...actual.map((value, channel) => Math.abs(value - expected[channel])));
  assert.ok(step <= LARGEST_COLOR_STEP, `${message}: rgb(${actual}) statt rgb(${expected}). Das sind ${step} Stufen Unterschied, erlaubt sind ${LARGEST_COLOR_STEP}`);
}

async function assertSameColorAsHeader(tab, when) {
  const header = await meanColorOnPage(tab, await tab.evaluate(BETWEEN_LOGO_AND_SIGN_IN));
  const beside = channelsOf(await tab.evaluate(COLOR_BESIDE_PAGE));
  assertSameColor(beside, header, `${when}: Die Fläche hinter der Uhr hat nicht die Farbe des Kopfes darunter`);
}

async function openCardFromTopOfPage(tab) {
  await tab.evaluate(`${CONTACT_IN_THE_FOOTER}.focus({ preventScroll: true })`);
  await tab.press("Enter");
  await tab.until("Die Karte „Schreib uns“ ist offen", CARD_OPEN);
  await tab.settle();
  assert.equal(await tab.evaluate("scrollY"), 0, "Die Seite steht bei offener Karte nicht mehr ganz oben");
}

async function closeCard(tab) {
  await tab.press("Escape");
  await tab.until("Die Karte ist zu", `!(${CARD_OPEN})`);
  await tab.settle();
}

describe("Seiten mit dem Fuß der Startseite: Die Farbe neben der Seite, die Safari hinter Uhr und Leiste zeigt", { skip: SKIP }, () => {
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
    const tab = await browser.openTab({ ...options, reducedMotion: true });
    try {
      assert.equal(await tab.open(path), statusExpectedAt(path), `Die gebaute Website hat keine Seite ${path}`);
      await tab.settle();
      await check(tab);
    } finally {
      await tab.close();
    }
  }

  test(`Steht jemand am Handy ganz oben auf ${MINUTE_USAGE.where}, ist die Fläche hinter der Uhr aubergine wie der Kopf`, () =>
    visit(MINUTE_USAGE.path, PHONE, async (tab) => {
      assert.equal(await tab.evaluate(COLOR_BESIDE_PAGE), AUBERGINE);
    }));

  test(`Rollt jemand am Handy ans Ende ${MINUTE_USAGE.where}, hat die Fläche unter dem Fuß dessen Farbe, und zurück am Anfang ist sie wieder aubergine`, () =>
    visit(MINUTE_USAGE.path, PHONE, async (tab) => {
      await scrollTo(tab, END_OF_PAGE);
      assert.equal(await tab.evaluate(COLOR_BESIDE_PAGE), FOOTER_CLOTH, "Am Seitenende");
      await scrollTo(tab, START_OF_PAGE);
      assert.equal(await tab.evaluate(COLOR_BESIDE_PAGE), AUBERGINE, "Zurück am Anfang");
    }));

  for (const { where, path } of [...SUBPAGES, MINUTE_USAGE]) {
    test(`Öffnet jemand am Handy am Ende ${where} die Kontakt-Karte, ist die Fläche unter dem Fuß so dunkel wie der abgedunkelte Fuß`, () =>
      visit(path, PHONE, async (tab) => {
        await scrollTo(tab, END_OF_PAGE);
        await openCardWith(tab, "Kontakt", CONTACT_IN_THE_FOOTER);
        await tab.settle();
        assert.equal(await tab.evaluate(COLOR_BESIDE_PAGE), DIMMED_FOOTER_CLOTH);
      }));
  }

  for (const { where, path } of [...SUBPAGES, ...LEGAL_PAGES]) {
    test(`Steht jemand am Handy ganz oben auf ${where}, hat die Fläche hinter der Uhr dieselbe Farbe wie der Kopf mit seinem Korn`, () =>
      visit(path, PHONE, (tab) => assertSameColorAsHeader(tab, "Ganz oben")));

    test(`Öffnet jemand am Handy ganz oben auf ${where} die Kontakt-Karte, ist die Fläche hinter der Uhr so dunkel wie der abgedunkelte Kopf, und nach dem Schließen wieder so hell wie er`, () =>
      visit(path, PHONE, async (tab) => {
        await openCardFromTopOfPage(tab);
        await assertSameColorAsHeader(tab, "Bei offener Karte");
        await closeCard(tab);
        await assertSameColorAsHeader(tab, "Nach dem Schließen");
      }));

    test(`Rollt jemand am Handy auf ${where} ans Ende, hat die Fläche unter dem Fuß dessen Farbe, und zurück am Anfang wieder die des Kopfes`, () =>
      visit(path, PHONE, async (tab) => {
        await scrollTo(tab, END_OF_PAGE);
        assert.equal(await tab.evaluate(COLOR_BESIDE_PAGE), FOOTER_CLOTH, "Am Seitenende");
        await scrollTo(tab, START_OF_PAGE);
        await assertSameColorAsHeader(tab, "Zurück am Anfang");
      }));
  }

  test("Ist die Cookie-Frage beantwortet und die Seite für unbekannte Adressen am Handy nur noch wenig höher als das Fenster, hat die Fläche ganz oben die Farbe des Kopfes und ist erst am Ende hell wie der Fuß", () =>
    visit(UNKNOWN_ADDRESS, PHONE_BARELY_SHORTER_THAN_UNKNOWN_ADDRESS, async (tab) => {
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", NECESSARY_ONLY)), `In der Cookie-Frage fehlt der Knopf „${NECESSARY_ONLY}“`);
      await tab.until("Die Cookie-Frage ist weg", COOKIE_QUESTION_GONE);
      await tab.settle();
      const scrollable = await tab.evaluate(SCROLLABLE_PX);
      assert.ok(scrollable > 0 && scrollable <= BARELY_SCROLLABLE_PX, `Die Seite lässt sich ${scrollable} px rollen statt 1 bis ${BARELY_SCROLLABLE_PX}, der Fall kommt so nicht vor`);

      await assertSameColorAsHeader(tab, "Ganz oben");
      await scrollTo(tab, END_OF_PAGE);
      assert.equal(await tab.evaluate(COLOR_BESIDE_PAGE), FOOTER_CLOTH, "Am Seitenende");
      await scrollTo(tab, START_OF_PAGE);
      await assertSameColorAsHeader(tab, "Zurück am Anfang");
    }));

  test("Passt die Seite für unbekannte Adressen am Rechner ganz ins Fenster, steht „Anmelden“ im Kopf trotzdem lesbar auf Aubergine", () =>
    visit(UNKNOWN_ADDRESS, DESKTOP_TALLER_THAN_UNKNOWN_ADDRESS, async (tab) => {
      assert.equal(await tab.evaluate(WHOLE_PAGE_IN_WINDOW), true, "Die Seite passt nicht ganz ins Fenster, der Fall kommt so nicht vor");
      const ground = await meanColorOnPage(tab, EMPTY_PART_OF_THE_HEADER);
      const text = channelsOf(await tab.evaluate(SIGN_IN_COLOR));
      const contrast = contrastOf({ backdrop: [], background: hexOf(ground), color: hexOf(text) });
      assert.ok(contrast >= AA_NORMAL_TEXT, `„Anmelden“ hat nur Kontrast ${contrast.toFixed(RATIO_DECIMALS)}, nötig ${AA_NORMAL_TEXT}`);
      assertSameColor(ground, channelsOf(GRAINED_AUBERGINE), "Der Grund des Kopfs ist nicht das Aubergine mit Korn");
    }));
});
