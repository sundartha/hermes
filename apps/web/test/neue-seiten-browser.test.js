import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { AA_NORMAL_TEXT, RATIO_DECIMALS, contrastOf } from "./kontrast.js";
import { flyingWing } from "./fluegel-im-browser.js";
import { assertClean as assertCleanPage, clickByText, findChrome, isShown, serveSite, shownText, startBrowser, UNKNOWN_ADDRESS, statusExpectedAt } from "./neue-seite-im-browser.js";
import { CANCEL_BUTTON_LABEL, CANCEL_BUTTON_LABEL_EN } from "../src/lib/subscribe.js";
import { WIDERRUF_LABEL } from "../src/lib/widerruf.js";

const GATEWAY_NAMED_IN_RENDER_YAML_CONNECT_SRC = "https://app.sundartha.com";
const LOGIN_TARGET = `${GATEWAY_NAMED_IN_RENDER_YAML_CONNECT_SRC}/auth/login`;
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${GATEWAY_NAMED_IN_RENDER_YAML_CONNECT_SRC}/api/cookie-consent`;
const CANCEL_PATH = "/kuendigen";
const WITHDRAW_PATH = "/widerruf";
const LEGAL_PATHS = Object.freeze({ imprint: "/impressum", privacy: "/datenschutz", terms: "/agb" });

const PAGE = UNKNOWN_ADDRESS;
const HOME = "/";
const PREVIEW_ADDRESSES = ["/neu/", "/neu/agb", "/neu/app/bezahlen?tarif=starter"];
const HTTP_NOT_FOUND = 404;
const PHONE = Object.freeze({ width: 320, height: 640 });
const DESKTOP = Object.freeze({ width: 1280, height: 800 });
const PHONE_HOME = Object.freeze({ width: 390, height: 844 });
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const OPAQUE = 1;
const BYTE_MAX = 255;
const HEX_RADIX = 16;
const HEX_DIGITS = 2;

const TEXT = {
  en: {
    brand: "Hermes by Sundartha",
    signIn: "Sign in",
    heading: /page not found/i,
    pricing: "Pricing",
    questions: "Questions",
    setup: "Setup",
    contact: "Contact",
    legal: { imprint: "Imprint", privacy: "Privacy", terms: "Terms" },
    cancel: CANCEL_BUTTON_LABEL_EN,
    withdraw: WIDERRUF_LABEL.en,
    cookieSettings: "Cookie settings",
    cookieTitle: "Cookies & privacy",
    cookiePrivacyPath: "/legal/privacy",
    necessaryOnly: "Necessary only",
  },
  de: {
    brand: "Hermes von Sundartha",
    signIn: "Anmelden",
    heading: /nicht gefunden/i,
    pricing: "Preise",
    questions: "Fragen",
    setup: "Einrichten",
    contact: "Kontakt",
    legal: { imprint: "Impressum", privacy: "Datenschutz", terms: "AGB" },
    cancel: CANCEL_BUTTON_LABEL,
    withdraw: WIDERRUF_LABEL.de,
    cookieSettings: "Cookie-Einstellungen",
    cookieTitle: "Cookies & Datenschutz",
    cookiePrivacyPath: "/datenschutz",
    necessaryOnly: "Nur notwendige",
  },
};

function shownLinks(root) {
  return root ? [...root.querySelectorAll("a")].filter(isShown) : [];
}

function describeLinks(root) {
  return shownLinks(root).map((link) => ({ text: shownText(link), href: link.href }));
}

function byteHex(value) {
  return Math.round(value).toString(HEX_RADIX).padStart(HEX_DIGITS, "0");
}

function hexOf(color) {
  const [red, green, blue, alpha = OPAQUE] = color.match(/[\d.]+/g).map(Number);
  return `#${[red, green, blue, alpha * BYTE_MAX].map(byteHex).join("")}`;
}

function lookOf(element, ground) {
  if (!element) return null;
  return { backdrop: [], background: hexOf(getComputedStyle(ground).backgroundColor), color: hexOf(getComputedStyle(element).color) };
}

function rowWithPricingAndTerms(links) {
  const pricing = links.find((link) => new URL(link.href).hash === "#preise");
  const terms = links.find((link) => /\/(agb|legal\/terms)$/.test(new URL(link.href).pathname));
  let row = pricing && terms ? pricing.parentElement : null;
  while (row && !row.contains(terms)) row = row.parentElement;
  return row;
}

function describeHeader(header) {
  const images = header ? [...header.querySelectorAll("img")].filter(isShown) : [];
  return {
    shown: isShown(header),
    images: images.map((image) => ({ src: image.currentSrc, loaded: image.complete && image.naturalWidth > 0 })),
    links: describeLinks(header),
  };
}

function describeMain(main) {
  const headings = main ? [...main.querySelectorAll("h1")].filter(isShown) : [];
  return { heading: headings.map(shownText).join(" "), links: describeLinks(main) };
}

function describeFooter(footer) {
  const links = shownLinks(footer);
  const row = rowWithPricingAndTerms(links);
  const buttons = footer ? [...footer.querySelectorAll("button")].filter(isShown) : [];
  return {
    shown: isShown(footer),
    links: links.map((link) => ({ text: shownText(link), href: link.href, inLinkRow: Boolean(row?.contains(link)) })),
    buttons: buttons.map(shownText),
  };
}

function opaqueGroundUnder(element) {
  let ground = element;
  while (ground && getComputedStyle(ground).backgroundColor.startsWith("rgba")) ground = ground.parentElement;
  return ground;
}

function describeCard(dialog) {
  if (!isShown(dialog)) return null;
  const box = dialog.getBoundingClientRect();
  const title = dialog.querySelector("h2");
  const ground = opaqueGroundUnder(dialog);
  const [question, privacy] = ground ? dialog.querySelectorAll("p") : [];
  return {
    title: title ? shownText(title) : "",
    questionLook: lookOf(question, ground),
    privacyLook: lookOf(privacy, ground),
    links: shownLinks(dialog).map((link) => new URL(link.href).pathname),
    inside: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
  };
}

function whatIsShown() {
  return {
    lang: document.documentElement.lang,
    scrollWidth: document.documentElement.scrollWidth,
    viewportWidth: innerWidth,
    wingFlies: Boolean(flyingWing()),
    header: describeHeader(document.querySelector("header")),
    main: describeMain(document.querySelector("main")),
    footer: describeFooter(document.querySelector("footer")),
    card: describeCard(document.querySelector("[data-consent-root] section")),
  };
}

const IN_PAGE_CONSTANTS = { OPAQUE, BYTE_MAX, HEX_RADIX, HEX_DIGITS };
const IN_PAGE_FUNCTIONS = [flyingWing, isShown, shownText, shownLinks, describeLinks, byteHex, hexOf, lookOf, rowWithPricingAndTerms, opaqueGroundUnder];
const IN_PAGE_DESCRIBERS = [describeHeader, describeMain, describeFooter, describeCard, whatIsShown];
const SHOWN = `(() => {
  ${Object.entries(IN_PAGE_CONSTANTS).map(([name, value]) => `const ${name} = ${value};`).join("\n")}
  ${[...IN_PAGE_FUNCTIONS, ...IN_PAGE_DESCRIBERS].map(String).join("\n")}
  return whatIsShown();
})()`;

function sameWords(shown, label) {
  return shown.toLowerCase() === label.toLowerCase();
}

function linkTo(links, label) {
  return links.find((link) => sameWords(link.text, label));
}

function assertLink(links, { label, href, where }) {
  const link = linkTo(links, label);
  const seen = links.map((candidate) => candidate.text).join(" | ");
  assert.ok(link, `${where}: kein sichtbarer Verweis „${label}“ (gesehen: ${seen})`);
  assert.equal(link.href, href, `${where}: „${label}“ führt auf ${link.href} statt auf ${href}`);
}

function assertReadable(look, what) {
  assert.ok(look, `Cookie-Karte: ${what} fehlt`);
  const ratio = contrastOf(look);
  const shown = `${look.color} auf ${look.background}`;
  assert.ok(ratio >= AA_NORMAL_TEXT, `Cookie-Karte: ${what} hat nur Kontrast ${ratio.toFixed(RATIO_DECIMALS)} (${shown}), nötig ${AA_NORMAL_TEXT}`);
}

function assertHeader(seen, { origin, lang }) {
  const words = TEXT[lang];
  const { header } = seen;
  assert.equal(seen.lang, lang, `<html lang> ist „${seen.lang}“ statt „${lang}“`);
  assert.ok(header.shown, "Kopf fehlt");
  assert.ok(header.images.length > 0 || seen.wingFlies, "Kopf: kein sichtbarer Flügel, und es fliegt auch keiner über die Seite");
  assert.ok(header.images.every((image) => image.loaded), "Kopf: Flügel nicht geladen");
  assertLink(header.links, { label: words.brand, href: `${origin}/`, where: "Kopf" });
  assertLink(header.links, { label: words.signIn, href: LOGIN_TARGET, where: "Kopf" });
}

function assertNotFoundText(seen, { origin, lang }) {
  const words = TEXT[lang];
  const home = `${origin}/`;
  const { main } = seen;
  assert.match(main.heading, words.heading, `Inhalt: Überschrift „${main.heading}“ passt nicht zur Seite für unbekannte Adressen`);
  assert.ok(main.links.some((link) => link.href === home), "Inhalt: kein Verweis zurück auf die Startseite");
}

function assertFooterLinks(links, { origin, lang }) {
  const words = TEXT[lang];
  const where = "Fuß";
  assertLink(links, { label: words.pricing, href: `${origin}/#preise`, where });
  assertLink(links, { label: words.questions, href: `${origin}/#fragen`, where });
  assert.equal(linkTo(links, words.setup), undefined, `${where}: Den Verweis „${words.setup}“ gibt es noch`);
  assert.ok(linkTo(links, words.contact), `${where}: kein Verweis „${words.contact}“`);
  for (const [slug, label] of Object.entries(words.legal)) assertLink(links, { label, href: `${origin}${LEGAL_PATHS[slug]}`, where });
}

function assertFooter(seen, { origin, lang }) {
  const words = TEXT[lang];
  const { footer } = seen;
  assert.ok(footer.shown, "Fuß fehlt");
  assertFooterLinks(footer.links, { origin, lang });
  assertLink(footer.links, { label: words.cancel, href: `${origin}${CANCEL_PATH}`, where: "Fuß" });
  assertLink(footer.links, { label: words.withdraw, href: `${origin}${WITHDRAW_PATH}`, where: "Fuß" });
  assert.ok(linkTo(footer.links, words.pricing).inLinkRow, "Fuß: Preise und AGB stehen nicht in einer Verweiszeile");
  for (const label of [words.cancel, words.withdraw]) {
    assert.equal(linkTo(footer.links, label).inLinkRow, false, `Fuß: „${label}“ steht in der Verweiszeile statt für sich`);
  }
  for (const button of ["DE", "EN", words.cookieSettings]) {
    const seenButtons = footer.buttons.join(" | ");
    assert.ok(footer.buttons.some((shown) => sameWords(shown, button)), `Fuß: kein Knopf „${button}“ (gesehen: ${seenButtons})`);
  }
  assert.ok(seen.scrollWidth <= seen.viewportWidth, `waagrechter Überlauf: ${seen.scrollWidth} px bei ${seen.viewportWidth} px Breite`);
}

function assertFrame(seen, place) {
  assertHeader(seen, place);
  assertNotFoundText(seen, place);
  assertFooter(seen, place);
}

function assertHomeFrame(seen, place) {
  assertHeader(seen, place);
  assertFooter(seen, place);
}

function assertCard(seen, lang) {
  const { card } = seen;
  assert.ok(card, "Die Cookie-Karte ist nicht offen");
  assert.ok(sameWords(card.title, TEXT[lang].cookieTitle), `Cookie-Karte: Titel „${card.title}“ statt „${TEXT[lang].cookieTitle}“`);
  assert.deepEqual(card.links, [TEXT[lang].cookiePrivacyPath], "Cookie-Karte: Der Verweis führt nicht zum Datenschutztext in der Sprache der Seite");
  assertReadable(card.questionLook, "Frage auf deckendem Grund");
  assertReadable(card.privacyLook, "Hinweis zum Datenschutz auf deckendem Grund");
  assert.ok(card.inside, "Cookie-Karte ragt aus dem Fenster");
  assert.ok(seen.scrollWidth <= seen.viewportWidth, `waagrechter Überlauf mit offener Cookie-Karte: ${seen.scrollWidth} px`);
}

function assertClean(tab) {
  return assertCleanPage(tab, { erlaubt: [CONSENT_LOG_ALLOWED_AFTER_DECISION] });
}

async function openNewPage(tab, page = PAGE) {
  const status = await tab.open(page);
  assert.equal(status, statusExpectedAt(page), `Die gebaute Website hat keine Seite ${page}`);
}

async function click(tab, { scope, label }) {
  assert.ok(await tab.evaluate(clickByText(scope, label)), `kein sichtbarer Knopf „${label}“ in ${scope}`);
  await tab.settle();
  return tab.evaluate(SHOWN);
}

function decideNecessaryOnly(tab, lang) {
  return click(tab, { scope: "[data-consent-root] button", label: TEXT[lang].necessaryOnly });
}

function homePageTests(context) {
  for (const [name, size] of [["390 px (Handy)", PHONE_HOME], ["1280 px (Rechner)", DESKTOP]]) {
    test(`Startseite bei ${name}: Kopf und Fuß englisch im neuen Rahmen, ohne CSP-Verstoß und fremde Anfragen`, async () => {
      const tab = await context().browser.openTab(size);
      try {
        await openNewPage(tab, HOME);
        assertCard(await tab.evaluate(SHOWN), "en");
        const decided = await decideNecessaryOnly(tab, "en");
        assertHomeFrame(decided, { origin: context().server.origin, lang: "en" });
        await assertClean(tab);
      } finally {
        await tab.close();
      }
    });
  }

  test("Startseite, Browser spricht Deutsch: Kopf, Fuß und Cookie-Karte stehen auf Deutsch", async () => {
    const tab = await context().browser.openTab({ ...PHONE_HOME, browserLanguage: "de-DE" });
    try {
      await openNewPage(tab, HOME);
      assertCard(await tab.evaluate(SHOWN), "de");
      assertHomeFrame(await decideNecessaryOnly(tab, "de"), { origin: context().server.origin, lang: "de" });
      await assertClean(tab);
    } finally {
      await tab.close();
    }
  });
}

describe("Rahmen der Website: Seite für unbekannte Adressen und Startseite im Browser", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    const env = { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: GATEWAY_NAMED_IN_RENDER_YAML_CONNECT_SRC };
    site = buildSite("neue-seiten-browser-", "dist", { env });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  for (const [name, size] of [["320 px (Handy)", PHONE], ["1280 px (Rechner)", DESKTOP]]) {
    test(`${name}: Kopf, Text, Fuß und Cookie-Karte englisch im neuen Rahmen, ohne CSP-Verstoß und fremde Anfragen`, async () => {
      const tab = await browser.openTab(size);
      try {
        await openNewPage(tab);
        assertCard(await tab.evaluate(SHOWN), "en");
        const decided = await decideNecessaryOnly(tab, "en");
        assert.equal(decided.card, null, "Nach „Necessary only“ ist die Cookie-Karte noch zu sehen");
        assertFrame(decided, { origin: server.origin, lang: "en" });
        const reopened = await click(tab, { scope: "footer button", label: TEXT.en.cookieSettings });
        assert.ok(reopened.card, "„Cookie settings“ öffnet die Cookie-Karte nicht wieder");
        await assertClean(tab);
      } finally {
        await tab.close();
      }
    });
  }

  test("Browser spricht Deutsch: Kopf, Text, Fuß und Cookie-Karte stehen auf Deutsch", async () => {
    const tab = await browser.openTab({ ...PHONE, browserLanguage: "de-DE" });
    try {
      await openNewPage(tab);
      assertCard(await tab.evaluate(SHOWN), "de");
      assertFrame(await decideNecessaryOnly(tab, "de"), { origin: server.origin, lang: "de" });
      await assertClean(tab);
    } finally {
      await tab.close();
    }
  });

  test("„DE“ schaltet auf Deutsch, das bleibt nach Neuladen, „EN“ schaltet zurück", async () => {
    const tab = await browser.openTab(DESKTOP);
    try {
      await openNewPage(tab);
      assert.equal((await tab.evaluate(SHOWN)).lang, "en", "Ein englischer Browser bekommt die Seite nicht auf Englisch");
      assertCard(await click(tab, { scope: "footer button", label: "DE" }), "de");
      await tab.reload();
      assertCard(await tab.evaluate(SHOWN), "de");
      assertFrame(await decideNecessaryOnly(tab, "de"), { origin: server.origin, lang: "de" });
      assertFrame(await click(tab, { scope: "footer button", label: "EN" }), { origin: server.origin, lang: "en" });
      await assertClean(tab);
    } finally {
      await tab.close();
    }
  });

  for (const address of PREVIEW_ADDRESSES) {
    test(`${address} gibt es nicht mehr: Status 404 mit der Seite für unbekannte Adressen, ohne Weiterleitung`, async () => {
      const tab = await browser.openTab(DESKTOP);
      try {
        assert.equal(await tab.open(address), HTTP_NOT_FOUND, `${address} antwortet nicht mit 404`);
        assertNotFoundText(await tab.evaluate(SHOWN), { origin: server.origin, lang: "en" });
        assert.equal(await tab.evaluate("location.href"), `${server.origin}${address}`, `${address} leitet weiter`);
      } finally {
        await tab.close();
      }
    });
  }

  homePageTests(() => ({ browser, server }));
});
