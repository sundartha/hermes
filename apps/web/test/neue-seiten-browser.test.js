import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { AA_NORMAL_TEXT, RATIO_DECIMALS, contrastOf } from "./kontrast.js";
import { findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { indexLegalContent, legalFooterLinks } from "../src/lib/legal.js";
import { CANCEL_BUTTON_LABEL, CANCEL_BUTTON_LABEL_EN } from "../src/lib/subscribe.js";
import { WIDERRUF_LABEL } from "../src/lib/widerruf.js";

const GATEWAY_NAMED_IN_RENDER_YAML_CONNECT_SRC = "https://app.sundartha.com";
const LOGIN_TARGET = `${GATEWAY_NAMED_IN_RENDER_YAML_CONNECT_SRC}/auth/login`;
const CANCEL_TARGET = `${GATEWAY_NAMED_IN_RENDER_YAML_CONNECT_SRC}/app#kuendigen`;
const CONSENT_LOG_ALLOWED_AFTER_DECISION = `${GATEWAY_NAMED_IN_RENDER_YAML_CONNECT_SRC}/api/cookie-consent`;
const WITHDRAW_PATH = "/widerruf";

const PAGE = "/neu/404";
const HOME = "/neu/";
const VERSIONS = Object.freeze({ phone: "handy", desktop: "desktop" });
const PICTURES_OF = Object.freeze({ handy: "/assets/gestaltung/handy/", desktop: "/assets/gestaltung/desktop/" });
const LEGAL_CONTENT_DIR = fileURLToPath(new URL("../src/data/legal", import.meta.url));
const PHONE = Object.freeze({ width: 320, height: 640 });
const DESKTOP = Object.freeze({ width: 1280, height: 800 });
const PHONE_HOME = Object.freeze({ width: 390, height: 844 });
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const OPAQUE = 1;
const ALPHA_INDEX = 3;
const BYTE_MAX = 255;
const HEX_RADIX = 16;
const HEX_DIGITS = 2;
const HTTP_OK = 200;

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
    necessaryOnly: "Nur notwendige",
  },
};

function legalHrefs(lang) {
  const modules = Object.fromEntries(
    readdirSync(LEGAL_CONTENT_DIR)
      .filter((name) => name.endsWith(".json"))
      .map((name) => [`../data/legal/${name}`, JSON.parse(readFileSync(join(LEGAL_CONTENT_DIR, name), "utf8"))]),
  );
  return Object.fromEntries(legalFooterLinks(indexLegalContent(modules), lang).map(({ slug, href }) => [slug, href]));
}

function isShown(element) {
  if (!element?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0;
}

function shownText(element) {
  return element.innerText.replace(/\s+/g, " ").trim();
}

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

function describeCard(dialog) {
  if (!isShown(dialog)) return null;
  const box = dialog.getBoundingClientRect();
  const title = dialog.querySelector("h2");
  return {
    title: title ? shownText(title) : "",
    background: getComputedStyle(dialog).backgroundColor,
    titleLook: lookOf(title, dialog),
    bodyLook: lookOf(dialog.querySelector("p"), dialog),
    inside: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
  };
}

function describeVersion(name) {
  const box = document.querySelector(`[data-fassung="${name}"]`);
  return box ? { shown: box.checkVisibility(), loaded: box.hasAttribute("data-geladen") } : null;
}

function whatIsShown() {
  return {
    lang: document.documentElement.lang,
    scrollWidth: document.documentElement.scrollWidth,
    viewportWidth: innerWidth,
    header: describeHeader(document.querySelector("header")),
    main: describeMain(document.querySelector("main")),
    footer: describeFooter(document.querySelector("footer")),
    card: describeCard(document.querySelector('[role="dialog"]')),
    versions: { handy: describeVersion("handy"), desktop: describeVersion("desktop") },
  };
}

const IN_PAGE_CONSTANTS = { OPAQUE, BYTE_MAX, HEX_RADIX, HEX_DIGITS };
const IN_PAGE_FUNCTIONS = [isShown, shownText, shownLinks, describeLinks, byteHex, hexOf, lookOf, rowWithPricingAndTerms];
const IN_PAGE_DESCRIBERS = [describeHeader, describeMain, describeFooter, describeCard, describeVersion, whatIsShown];
const SHOWN = `(() => {
  ${Object.entries(IN_PAGE_CONSTANTS).map(([name, value]) => `const ${name} = ${value};`).join("\n")}
  ${[...IN_PAGE_FUNCTIONS, ...IN_PAGE_DESCRIBERS].map(String).join("\n")}
  return whatIsShown();
})()`;

function clickByText(scope, label) {
  return `(() => {
    const wanted = ${JSON.stringify(label.toLowerCase())};
    const target = [...document.querySelectorAll(${JSON.stringify(scope)})].find((candidate) => candidate.checkVisibility() && candidate.innerText.trim().toLowerCase() === wanted);
    target?.click();
    return Boolean(target);
  })()`;
}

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
  assert.ok(header.images.length > 0, "Kopf: kein sichtbarer Flügel");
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

function assertFooterLinks(links, { origin, lang, phone }) {
  const words = TEXT[lang];
  const [only, absent, onlyHref, where] = phone
    ? [words.questions, words.setup, "/#fragen", "Fuß (Handy)"]
    : [words.setup, words.questions, "/#loslegen", "Fuß (Desktop)"];
  assertLink(links, { label: words.pricing, href: `${origin}/#preise`, where });
  assertLink(links, { label: only, href: `${origin}${onlyHref}`, where });
  assert.equal(linkTo(links, absent), undefined, `${where}: „${absent}“ gehört in die andere Fassung`);
  assert.ok(linkTo(links, words.contact), `${where}: kein Verweis „${words.contact}“`);
  const legal = legalHrefs(lang);
  for (const [slug, label] of Object.entries(words.legal)) assertLink(links, { label, href: `${origin}${legal[slug]}`, where });
}

function assertFooter(seen, { origin, lang, phone }) {
  const words = TEXT[lang];
  const { footer } = seen;
  assert.ok(footer.shown, "Fuß fehlt");
  assertFooterLinks(footer.links, { origin, lang, phone });
  assertLink(footer.links, { label: words.cancel, href: CANCEL_TARGET, where: "Fuß" });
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
  const channels = card.background.match(/[\d.]+/g);
  const alpha = Number(channels[ALPHA_INDEX] ?? OPAQUE);
  assert.equal(alpha, OPAQUE, `Cookie-Karte: Hintergrund ${card.background} ist durchsichtig`);
  assertReadable(card.titleLook, "Titel");
  assertReadable(card.bodyLook, "Text");
  assert.ok(card.inside, "Cookie-Karte ragt aus dem Fenster");
  assert.ok(seen.scrollWidth <= seen.viewportWidth, `waagrechter Überlauf mit offener Cookie-Karte: ${seen.scrollWidth} px`);
}

async function assertClean(tab) {
  assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy aus render.yaml");
  const foreign = tab.foreign.filter((url) => url !== CONSENT_LOG_ALLOWED_AFTER_DECISION);
  assert.deepEqual(foreign, [], "Die Seite fragt einen fremden Ursprung an");
}

async function openNewPage(tab, page = PAGE) {
  const status = await tab.open(page);
  assert.equal(status, HTTP_OK, `Die gebaute Website hat keine Seite ${page}`);
}

function ownScripts(tab, origin) {
  return tab.requests.filter((url) => new URL(url).origin === origin && new URL(url).pathname.endsWith(".js"));
}

function picturesFrom(tab, name) {
  return tab.requests.filter((url) => new URL(url).pathname.startsWith(PICTURES_OF[name]));
}

function versionLoaded(name) {
  return `document.querySelector('[data-fassung="${name}"]')?.hasAttribute("data-geladen") === true`;
}

async function waitUntilLoaded(tab, name) {
  await tab.until(`Das Skriptmodul der Fassung „${name}“ läuft (data-geladen am Behälter [data-fassung="${name}"])`, versionLoaded(name));
  return tab.evaluate(SHOWN);
}

function assertOnlyVersion(seen, tab, { shown, hidden }) {
  const { versions } = seen;
  assert.ok(versions[shown], `Die Startseite hat keinen Behälter [data-fassung="${shown}"]`);
  assert.ok(versions[hidden], `Die Startseite hat keinen Behälter [data-fassung="${hidden}"]`);
  assert.equal(versions[shown].shown, true, `Bei ${seen.viewportWidth} px ist die Fassung „${shown}“ nicht zu sehen`);
  assert.equal(versions[hidden].shown, false, `Bei ${seen.viewportWidth} px ist auch die Fassung „${hidden}“ zu sehen`);
  assert.equal(versions[shown].loaded, true, `Bei ${seen.viewportWidth} px läuft das Skriptmodul der Fassung „${shown}“ nicht`);
  assert.equal(versions[hidden].loaded, false, `Bei ${seen.viewportWidth} px läuft auch das Skriptmodul der Fassung „${hidden}“`);
  assert.deepEqual(picturesFrom(tab, hidden), [], `Bei ${seen.viewportWidth} px lädt die Seite Bilder der versteckten Fassung „${hidden}“`);
}

async function click(tab, { scope, label }) {
  assert.ok(await tab.evaluate(clickByText(scope, label)), `kein sichtbarer Knopf „${label}“ in ${scope}`);
  await tab.settle();
  return tab.evaluate(SHOWN);
}

function decideNecessaryOnly(tab, lang) {
  return click(tab, { scope: '[role="dialog"] button', label: TEXT[lang].necessaryOnly });
}

function homePageTests(context) {
  for (const [start, other] of [
    [{ name: "390 px (Handy)", size: PHONE_HOME, shown: VERSIONS.phone }, { size: DESKTOP, shown: VERSIONS.desktop }],
    [{ name: "1280 px (Rechner)", size: DESKTOP, shown: VERSIONS.desktop }, { size: PHONE_HOME, shown: VERSIONS.phone }],
  ]) {
    test(`Startseite /neu/ bei ${start.name}: nur die Fassung „${start.shown}“ ist zu sehen und geladen, über die Grenze kommt die andere einmal nach`, async () => {
      const tab = await context().browser.openTab(start.size);
      try {
        await openNewPage(tab, HOME);
        const first = await waitUntilLoaded(tab, start.shown);
        assertOnlyVersion(first, tab, { shown: start.shown, hidden: other.shown });
        const scriptsBefore = ownScripts(tab, context().server.origin);

        await tab.resize(other.size);
        const crossed = await waitUntilLoaded(tab, other.shown);
        assert.equal(crossed.versions[other.shown].shown, true, `Nach der Größenänderung auf ${other.size.width} px ist „${other.shown}“ nicht zu sehen`);
        assert.equal(crossed.versions[start.shown].shown, false, `Nach der Größenänderung auf ${other.size.width} px ist „${start.shown}“ noch zu sehen`);
        const fetchedOnCrossing = ownScripts(tab, context().server.origin).filter((url) => !scriptsBefore.includes(url));
        assert.ok(
          fetchedOnCrossing.length > 0,
          `Das Skriptmodul der Fassung „${other.shown}“ war schon vor der Größenänderung angefragt (bei ${start.size.width} px: ${scriptsBefore.join(", ")})`,
        );

        const scriptsAfterCrossing = ownScripts(tab, context().server.origin);
        await tab.resize(start.size);
        await tab.resize(other.size);
        const again = await tab.evaluate(SHOWN);
        assert.equal(again.versions[other.shown].shown, true, `Nach dem Hin und Her ist „${other.shown}“ nicht zu sehen`);
        assert.deepEqual(
          ownScripts(tab, context().server.origin).slice(scriptsAfterCrossing.length),
          [],
          "Nach erneutem Hin und Her über die Grenze werden Skriptmodule ein zweites Mal angefragt",
        );
        await assertClean(tab);
      } finally {
        await tab.close();
      }
    });
  }

  for (const [name, size] of [["390 px (Handy)", PHONE_HOME], ["1280 px (Rechner)", DESKTOP]]) {
    test(`Startseite /neu/ bei ${name}: Kopf und Fuß englisch im neuen Rahmen, ohne CSP-Verstoß und fremde Anfragen`, async () => {
      const tab = await context().browser.openTab(size);
      try {
        await openNewPage(tab, HOME);
        assertCard(await tab.evaluate(SHOWN), "en");
        const decided = await decideNecessaryOnly(tab, "en");
        assertHomeFrame(decided, { origin: context().server.origin, lang: "en", phone: size === PHONE_HOME });
        await assertClean(tab);
      } finally {
        await tab.close();
      }
    });
  }

  test("Startseite /neu/, Browser spricht Deutsch: Kopf, Fuß und Cookie-Karte stehen auf Deutsch", async () => {
    const tab = await context().browser.openTab({ ...PHONE_HOME, browserLanguage: "de-DE" });
    try {
      await openNewPage(tab, HOME);
      assertCard(await tab.evaluate(SHOWN), "de");
      assertHomeFrame(await decideNecessaryOnly(tab, "de"), { origin: context().server.origin, lang: "de", phone: true });
      await assertClean(tab);
    } finally {
      await tab.close();
    }
  });
}

describe("Neue Seiten /neu/404 und /neu/ im Browser", { skip: SKIP }, () => {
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
        assertFrame(decided, { origin: server.origin, lang: "en", phone: size === PHONE });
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
      assertFrame(await decideNecessaryOnly(tab, "de"), { origin: server.origin, lang: "de", phone: true });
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
      assertFrame(await decideNecessaryOnly(tab, "de"), { origin: server.origin, lang: "de", phone: false });
      assertFrame(await click(tab, { scope: "footer button", label: "EN" }), { origin: server.origin, lang: "en", phone: false });
      await assertClean(tab);
    } finally {
      await tab.close();
    }
  });


  homePageTests(() => ({ browser, server }));
});
