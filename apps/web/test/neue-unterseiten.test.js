import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { AA_NORMAL_TEXT, RATIO_DECIMALS, contrastOf } from "./kontrast.js";
import { findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { LEGAL_TRANSLATION_NOTICE } from "../src/lib/legal.js";
import { CANCEL_BUTTON_LABEL, CANCEL_BUTTON_LABEL_EN } from "../src/lib/subscribe.js";
import { WIDERRUF_LABEL } from "../src/lib/widerruf.js";

const GATEWAY = "https://app.sundartha.com";
const CANCEL_IN_CUSTOMER_AREA = `${GATEWAY}/app#kuendigen`;
const CONTACT = "kontakt@sundartha.com";
const CANCEL_PATH = "/kuendigen";
const WITHDRAW_PATH = "/widerruf";
const HTTP_OK = 200;
const OPAQUE = 1;
const BYTE_MAX = 255;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 320, height: 640 });
const DESKTOP = Object.freeze({ width: 1280, height: 800 });
const CAMERA_CUTOUT_PX = 48;
const PHONE_SIDEWAYS = Object.freeze({ width: 690, height: 320, cutout: CAMERA_CUTOUT_PX });
const LANGUAGES = [
  { lang: "de", browserLanguage: "de-DE", other: "en" },
  { lang: "en", browserLanguage: "en-US", other: "de" },
];

const SUBPAGES = [
  {
    path: "/neu/404",
    de: { title: /nicht gefunden/i, heading: /nicht gefunden/i, content: /Diese Seite gibt es nicht/ },
    en: { title: /not found/i, heading: /not found/i, content: /This page does not exist/ },
  },
  {
    path: "/neu/kuendigen",
    de: { title: /kündigen/i, heading: /kündigen/i, content: /Du kannst deinen Hermes-Vertrag jederzeit kündigen/ },
    en: { title: /cancel/i, heading: /cancel/i, content: /You can cancel your Hermes contract at any time/ },
  },
  {
    path: "/neu/impressum",
    de: { title: /Impressum/, heading: /^Impressum$/, content: /Anbieter des Telefon-Assistenten Hermes/ },
    en: { title: /Imprint/, heading: /^Imprint$/, content: /provider of the Hermes phone assistant/ },
  },
  {
    path: "/neu/datenschutz",
    de: { title: /Datenschutz/, heading: /^Datenschutz$/, content: /Verantwortlich für die Verarbeitung ist/ },
    en: { title: /Privacy/, heading: /^Privacy$/, content: /The controller responsible for the processing is/ },
  },
  {
    path: "/neu/agb",
    de: { title: /AGB|Geschäftsbedingungen/, heading: /^Allgemeine Geschäftsbedingungen$/, content: /Diese Bedingungen gelten für die Nutzung/ },
    en: { title: /Terms/, heading: /^General Terms and Conditions$/, content: /These terms apply to the use/ },
  },
];
const LEGAL_PAGES = { "/neu/impressum": "imprint", "/neu/datenschutz": "privacy", "/neu/agb": "terms" };
const NEW_PAGES = ["/neu/", ...SUBPAGES.map(({ path }) => path)];

const WORDS = {
  de: { cancel: CANCEL_BUTTON_LABEL, withdraw: WIDERRUF_LABEL.de, skip: "Zum Inhalt springen", necessaryOnly: "Nur notwendige", legal: { Impressum: "/impressum", Datenschutz: "/datenschutz", AGB: "/agb" } },
  en: { cancel: CANCEL_BUTTON_LABEL_EN, withdraw: WIDERRUF_LABEL.en, skip: "Skip to content", necessaryOnly: "Necessary only", legal: { Imprint: "/impressum", Privacy: "/datenschutz", Terms: "/agb" } },
};

const ENGLISH_CANCEL_FACTS = [
  /at the end of the current billing period/,
  /after signing in, if needed/,
  /the exact date on which the cancellation takes effect/,
  /no sign-in needed/,
];

function plain(text) {
  return text.replaceAll("\u00AD", "").replace(/\s+/g, " ").trim();
}

function isShown(element) {
  return element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
}

function linesOf(element) {
  const lines = element.innerText.split("\n");
  return lines.map(plain).filter(Boolean);
}

function shownLinks(root) {
  return [...root.querySelectorAll("a")].filter(isShown).map((link) => ({ text: plain(link.innerText), href: link.href }));
}

function withAncestors(element) {
  return element ? [element, ...withAncestors(element.parentElement)] : [];
}

function backgroundOf(element) {
  return getComputedStyle(element).backgroundColor;
}

function groundOf(element) {
  return withAncestors(element).find((box) => backgroundOf(box) !== "rgba(0, 0, 0, 0)");
}

function lookOf(element) {
  const [background, ...behind] = withAncestors(element).map(backgroundOf);
  return { color: getComputedStyle(element).color, background, backdrop: behind.reverse() };
}

function sticksOut(inner, frame, [start, end]) {
  const tolerancePx = 1;
  return inner[start] < frame[start] - tolerancePx || inner[end] > frame[end] + tolerancePx;
}

function isCutOff(element, box) {
  if (sticksOut(box, { left: 0, right: innerWidth }, ["left", "right"])) return true;
  return withAncestors(element).filter((parent) => !parent.matches("html, body")).some((parent) => {
    const { overflowX, overflowY } = getComputedStyle(parent);
    const frame = parent.getBoundingClientRect();
    return (overflowX !== "visible" && sticksOut(box, frame, ["left", "right"])) || (overflowY !== "visible" && sticksOut(box, frame, ["top", "bottom"]));
  });
}

function shownTexts(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const element = node.parentElement;
    if (!plain(node.data) || !isShown(element)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const boxes = [...range.getClientRects()];
    const left = Math.min(...boxes.map((box) => box.left));
    const right = Math.max(...boxes.map((box) => box.right));
    texts.push({ text: plain(node.data), left, right, cutOff: boxes.some((box) => isCutOff(element, box)), look: lookOf(element) });
  }
  return texts;
}

function bandOf(heading, paragraph) {
  const band = heading && groundOf(heading);
  if (!band || band === groundOf(paragraph)) return null;
  const { left, right } = band.getBoundingClientRect();
  return { left, right };
}

function whatIsShown() {
  const main = document.querySelector("main");
  const headings = [...main.querySelectorAll("h1")].filter(isShown);
  return {
    address: location.pathname,
    lang: document.documentElement.lang,
    title: document.title,
    headings: headings.map((heading) => plain(heading.innerText)),
    content: plain(main.innerText),
    contentLines: linesOf(main),
    sectionHeadings: [...main.querySelectorAll("h2")].filter(isShown).map((heading) => plain(heading.innerText)),
    contentLinks: shownLinks(main),
    footerLinks: shownLinks(document.querySelector("footer")),
    texts: shownTexts(main),
    band: bandOf(headings[0], [...main.querySelectorAll("p")].find(isShown)),
    scrollWidth: document.documentElement.scrollWidth,
    viewportWidth: document.documentElement.clientWidth,
  };
}

function whatHasFocus() {
  const element = document.activeElement;
  const box = element.getBoundingClientRect();
  const half = 0.5;
  const onTop = document.elementFromPoint(box.left + box.width * half, box.top + box.height * half);
  return {
    tag: element.localName,
    text: element === document.body ? "" : plain(element.innerText),
    visible: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight && element.contains(onTop),
  };
}

const IN_PAGE = [plain, isShown, linesOf, shownLinks, withAncestors, backgroundOf, groundOf, lookOf, sticksOut, isCutOff, shownTexts, bandOf];

function inPage(tab, describer) {
  return tab.evaluate(`(() => { ${IN_PAGE.map(String).join("\n")}\n return (${describer})(); })()`);
}

async function clickButton(tab, scope, label) {
  const clicked = await tab.evaluate(`(() => {
    const button = [...document.querySelectorAll(${JSON.stringify(`${scope} button`)})]
      .find((candidate) => candidate.checkVisibility() && candidate.innerText.trim().toLowerCase() === ${JSON.stringify(label.toLowerCase())});
    button?.click();
    return Boolean(button);
  })()`);
  assert.ok(clicked, `kein sichtbarer Knopf „${label}“ in ${scope}`);
  await tab.settle();
}

function assertLink(links, { label, href, where }) {
  const seen = links.map((link) => `${link.text} → ${link.href}`).join(" | ");
  const link = links.find(({ text }) => text === label);
  assert.ok(link, `${where}: kein sichtbarer Verweis „${label}“ (gesehen: ${seen})`);
  assert.equal(link.href, href, `${where}: „${label}“ führt auf ein falsches Ziel`);
}

function assertOnlyInLanguage(seen, page, { lang, other }) {
  assert.equal(seen.lang, lang, `${page.path}: <html lang> ist falsch`);
  assert.equal(seen.headings.length, 1, `${page.path}: genau eine sichtbare Überschrift erwartet, gesehen: ${seen.headings.join(" | ")}`);
  for (const [part, text] of Object.entries({ title: seen.title, heading: seen.headings[0], content: seen.content })) {
    assert.match(text, page[lang][part], `${page.path}: ${part} steht nicht in der Sprache „${lang}“: ${text}`);
    assert.doesNotMatch(text, page[other][part], `${page.path}: ${part} zeigt auch die Sprache „${other}“: ${text}`);
  }
}

function assertNothingCutOff(seen, path) {
  assert.ok(seen.scrollWidth <= seen.viewportWidth, `${path}: waagrechter Überlauf, ${seen.scrollWidth} px bei ${seen.viewportWidth} px Breite`);
  const cut = seen.texts.filter(({ cutOff }) => cutOff).map(({ text }) => text);
  assert.deepEqual(cut, [], `${path}: abgeschnittener Text: ${cut.join(" | ")}`);
}

function hexOf(color) {
  const [red, green, blue, alpha = OPAQUE] = color.match(/[\d.]+/g).map(Number);
  const bytes = [red, green, blue, alpha * BYTE_MAX].map(Math.round);
  return `#${Buffer.from(bytes).toString("hex")}`;
}

function contrastIn({ color, background, backdrop }) {
  return contrastOf({ color: hexOf(color), background: hexOf(background), backdrop: backdrop.map(hexOf) });
}

function assertReadable(seen, path) {
  const ratios = seen.texts.map(({ text, look }) => ({ text, ratio: contrastIn(look) }));
  const faint = ratios
    .filter(({ ratio }) => ratio < AA_NORMAL_TEXT)
    .map(({ text, ratio }) => `„${text}“ ${ratio.toFixed(RATIO_DECIMALS)}:1`);
  assert.deepEqual(faint, [], `${path}: Text mit zu wenig Kontrast, nötig ${AA_NORMAL_TEXT}:1: ${faint.join(" | ")}`);
}

function assertHeadingBand({ band, viewportWidth }, path) {
  assert.ok(band, `${path}: Die Überschrift steht nicht in einem eigenen farbigen Band über dem Lesetext`);
  assert.ok(
    band.left <= 0 && band.right >= viewportWidth,
    `${path}: Das Band der Überschrift reicht nur von ${band.left} bis ${band.right} px, das Fenster ist ${viewportWidth} px breit`,
  );
}

function assertClearOfCutout({ texts, viewportWidth }, { path, cutout }) {
  const tolerancePx = 1;
  const covered = texts
    .filter(({ left, right }) => left < cutout - tolerancePx || right > viewportWidth - cutout + tolerancePx)
    .map(({ text, left, right }) => `„${text}“ von ${Math.round(left)} bis ${Math.round(right)} px`);
  assert.ok(texts.length > 0, `${path}: kein sichtbarer Text`);
  assert.deepEqual(covered, [], `${path}: Text liegt unter der ${cutout} px breiten Kamera-Aussparung: ${covered.join(" | ")}`);
}

function legalDocument(slug, lang) {
  return JSON.parse(readFileSync(new URL(`../src/data/legal/${slug}.${lang}.json`, import.meta.url), "utf8"));
}

function assertSameWording(shown, expected, path) {
  const longer = shown.length > expected.length ? shown : expected;
  const index = longer.findIndex((line, position) => shown[position] !== expected[position]);
  if (index < 0) return;
  assert.equal(shown[index], expected[index], `${path}: Der Wortlaut weicht ab Absatz ${index + 1} vom Rechtstext ab`);
}

function legalPageTests(look) {
  for (const [path, slug] of Object.entries(LEGAL_PAGES)) {
    for (const { lang, browserLanguage } of LANGUAGES) {
      test(`${path}, Browser spricht „${lang}“: Der Rechtstext steht vollständig und wortgleich da, nur die Übersetzung nennt sich unverbindlich`, async () => {
        const { contentLines, sectionHeadings } = await look(path, { ...DESKTOP, browserLanguage });
        const { title, sections, note = "" } = legalDocument(slug, lang);
        const wording = [title, ...sections.flatMap(({ heading, text }) => [heading, text]), note].map(plain).filter(Boolean);
        assertSameWording(contentLines.filter((line) => line !== LEGAL_TRANSLATION_NOTICE), wording, path);
        assert.deepEqual(sectionHeadings, sections.map(({ heading }) => plain(heading)), `${path}: Screenreader finden die Abschnitte nicht als Überschriften`);
        const notices = contentLines.filter((line) => line === LEGAL_TRANSLATION_NOTICE).length;
        assert.equal(notices, lang === "en" ? 1 : 0, `${path}: Hinweis „${LEGAL_TRANSLATION_NOTICE}“ steht ${notices}-mal da`);
      });
    }
  }
}

function cancelPageTests(look, origin) {
  test("/neu/kuendigen zeigt auf Deutsch den Text der heutigen Seite /kuendigen", async () => {
    const german = { ...DESKTOP, browserLanguage: "de-DE" };
    const today = await look(CANCEL_PATH, german);
    const isStepNumber = (line) => /^\d+$/.test(line);
    const lines = today.contentLines.filter((line) => !isStepNumber(line) && !today.headings.includes(line));
    assert.ok(lines.includes(CANCEL_BUTTON_LABEL), "Auf der heutigen Seite /kuendigen wurde kein Text gefunden, der Vergleich sucht nichts");
    const { content } = await look("/neu/kuendigen", german);
    const missing = lines.filter((line) => !content.includes(line));
    assert.deepEqual(missing, [], `Auf /neu/kuendigen fehlt Text der heutigen Seite: ${missing.join(" | ")}`);
  });

  test("/neu/kuendigen nennt auf Englisch Frist, Weg im Kundenbereich und Weg per E-Mail ohne Anmeldung", async () => {
    const { content } = await look("/neu/kuendigen", DESKTOP);
    for (const fact of ENGLISH_CANCEL_FACTS) assert.match(content, fact);
  });

  for (const { lang, browserLanguage } of LANGUAGES) {
    test(`/neu/kuendigen, Browser spricht „${lang}“: Der Knopf führt zur Kündigung im Kundenbereich, daneben steht die E-Mail-Adresse`, async () => {
      const { contentLinks } = await look("/neu/kuendigen", { ...PHONE, browserLanguage });
      assertLink(contentLinks, { label: WORDS[lang].cancel, href: CANCEL_IN_CUSTOMER_AREA, where: "Inhalt" });
      assertLink(contentLinks, { label: CONTACT, href: `mailto:${CONTACT}`, where: "Inhalt" });
    });
  }

  test("„Verträge hier kündigen“ im Fuß öffnet ohne Anmeldung eine Seite mit dem Kündigungsknopf", async () => {
    const german = { ...PHONE, browserLanguage: "de-DE" };
    const { footerLinks } = await look("/neu/404", german);
    const target = new URL(footerLinks.find(({ text }) => text === CANCEL_BUTTON_LABEL).href);
    assert.equal(target.origin, origin(), "Der Verweis verlässt die Website und führt in die Anmeldung");
    const { contentLinks } = await look(target.pathname, german);
    assertLink(contentLinks, { label: CANCEL_BUTTON_LABEL, href: CANCEL_IN_CUSTOMER_AREA, where: target.pathname });
  });
}

describe("Neue Unterseiten im Browser", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("neue-unterseiten-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: GATEWAY } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function visit(path, options, check) {
    const tab = await browser.openTab(options);
    try {
      assert.equal(await tab.open(path), HTTP_OK, `Die gebaute Website hat keine Seite ${path}`);
      return await check(tab);
    } finally {
      await tab.close();
    }
  }

  const look = (path, options) => visit(path, options, (tab) => inPage(tab, whatIsShown));

  for (const page of SUBPAGES) {
    const { path } = page;
    for (const size of [PHONE, DESKTOP]) {
      for (const language of LANGUAGES) {
        const { lang, browserLanguage } = language;
        const situation = `${path} bei ${size.width} px, Browser spricht „${lang}“`;

        test(`${situation}: vollständig lesbar, Überschrift im Band über die ganze Breite`, async () => {
          const seen = await look(path, { ...size, browserLanguage });
          assertNothingCutOff(seen, path);
          assertReadable(seen, path);
          assertHeadingBand(seen, path);
        });

        test(`${situation}: nur diese Sprache, Rechtstexte, Kündigen und Widerruf im Fuß, keine fremde Anfrage`, () =>
          visit(path, { ...size, browserLanguage }, async (tab) => {
            const seen = await inPage(tab, whatIsShown);
            assertOnlyInLanguage(seen, page, language);
            const where = `${path}, Fuß`;
            assertLink(seen.footerLinks, { label: WORDS[lang].cancel, href: `${server.origin}${CANCEL_PATH}`, where });
            assertLink(seen.footerLinks, { label: WORDS[lang].withdraw, href: `${server.origin}${WITHDRAW_PATH}`, where });
            for (const [label, target] of Object.entries(WORDS[lang].legal)) {
              assertLink(seen.footerLinks, { label, href: `${server.origin}${target}`, where });
            }
            assert.deepEqual(await tab.violations(), [], `${path} verstößt gegen die Content-Security-Policy aus render.yaml`);
            assert.deepEqual(tab.foreign, [], `${path} fragt beim Öffnen eine fremde Adresse an`);
          }));
      }
    }

    test(`${path} auf dem quer gehaltenen Handy: kein Text liegt unter der Kamera-Aussparung`, async () => {
      assertClearOfCutout(await look(path, PHONE_SIDEWAYS), { path, cutout: PHONE_SIDEWAYS.cutout });
    });

    test(`${path}: „DE“ und „EN“ schalten bei gleicher Adresse um, die Wahl bleibt nach Neuladen`, () =>
      visit(path, DESKTOP, async (tab) => {
        const { address } = await inPage(tab, whatIsShown);
        for (const language of LANGUAGES) {
          await clickButton(tab, "footer", language.lang);
          assertOnlyInLanguage(await inPage(tab, whatIsShown), page, language);
          await tab.reload();
          const reloaded = await inPage(tab, whatIsShown);
          assertOnlyInLanguage(reloaded, page, language);
          assert.equal(reloaded.address, address, "Die Sprachwahl führt auf eine andere Adresse");
        }
      }));
  }

  for (const path of NEW_PAGES) {
    for (const { lang, browserLanguage } of LANGUAGES) {
      const { skip, necessaryOnly } = WORDS[lang];
      test(`${path}, Browser spricht „${lang}“: Die erste Tabulatortaste zeigt „${skip}“, Enter führt zum Inhalt`, () =>
        visit(path, { ...PHONE, browserLanguage }, async (tab) => {
          await clickButton(tab, '[role="dialog"]', necessaryOnly);
          await tab.reload();
          await tab.press("Tab");
          const first = await inPage(tab, whatHasFocus);
          assert.equal(first.text, skip, "Die erste Tabulatortaste führt nicht auf den Sprunglink");
          assert.ok(first.visible, "Der Sprunglink hat den Fokus, ist aber nicht zu sehen");
          await tab.press("Enter");
          assert.equal((await inPage(tab, whatHasFocus)).tag, "main", "Nach dem Sprunglink liegt der Fokus nicht auf dem Inhalt");
        }));
    }
  }

  legalPageTests(look);
  cancelPageTests(look, () => server.origin);
});
