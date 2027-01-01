import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { sharedPages } from "./gemeinsame-seite.js";
import { AA_NORMAL_TEXT, RATIO_DECIMALS, contrastOf } from "./kontrast.js";
import { assertClearOfCutout, findChrome, serveSite, startBrowser, statusExpectedAt, UNKNOWN_ADDRESS } from "./neue-seite-im-browser.js";
import { LEGAL_TRANSLATION_NOTICE } from "../src/lib/legal.js";
import { CANCEL_BUTTON_LABEL, CANCEL_BUTTON_LABEL_EN } from "../src/lib/subscribe.js";
import { WIDERRUF_LABEL } from "../src/lib/widerruf.js";

const GATEWAY = "https://app.sundartha.com";
const CANCEL_IN_CUSTOMER_AREA = `${GATEWAY}/app#kuendigen`;
const PREFILL_FROM_ACCOUNT = `${GATEWAY}/api/widerruf/angaben`;
const MINUTE_USAGE = `${GATEWAY}/api/minutenverbrauch`;
const CONTACT = "kontakt@sundartha.com";
const CANCEL_PATH = "/kuendigen";
const WITHDRAW_PATH = "/widerruf";
const SUPPORT_PATH = "/support";
const FORM_PATH = "/widerruf";
const UNDO_PATH = "/widerruf/rueckgaengig";
const UNDO_LINK = `${UNDO_PATH}#schluessel=41.erfunden`;
const MIN_TOUCH_PX = 44;
const MIN_LINK_PX = 24;
const MIN_FIELD_FONT_PX = 16;
const MOST_TAB_STOPS = 20;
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

const LEGAL_TEXTS = {
  imprint: {
    de: { title: /Impressum/, heading: /^Impressum$/, content: /Gemeinsam vertretungsberechtigte Geschäftsführer/ },
    en: { title: /Imprint/, heading: /^Imprint$/, content: /Managing directors with joint power/ },
  },
  privacy: {
    de: { title: /Datenschutz/, heading: /^Datenschutz$/, content: /Wir zeichnen keine Gespräche als Ton auf/ },
    en: { title: /Privacy/, heading: /^Privacy$/, content: /We do not make audio recordings of calls/ },
  },
  terms: {
    de: { title: /AGB|Geschäftsbedingungen/, heading: /^Allgemeine Geschäftsbedingungen$/, content: /Diese Bedingungen gelten für den Telefon-Assistenten/ },
    en: { title: /Terms/, heading: /^General Terms and Conditions$/, content: /These terms apply to the telephone assistant/ },
  },
};
const LEGAL_PAGES = { "/impressum": "imprint", "/datenschutz": "privacy", "/agb": "terms" };
const SECOND_ADDRESSES = { "/legal/imprint": "/impressum", "/legal/privacy": "/datenschutz", "/legal/terms": "/agb" };
const DIFFERS_PER_ADDRESS = /^<(?:link rel="canonical"|meta property="og:url"|meta name="robots")/;
const LEGAL_SUBPAGES = Object.entries(LEGAL_PAGES).map(([path, slug]) => ({ path, ...LEGAL_TEXTS[slug] }));

const SUBPAGES = [
  {
    path: UNKNOWN_ADDRESS,
    de: { title: /nicht gefunden/i, heading: /nicht gefunden/i, content: /Diese Seite gibt es nicht/ },
    en: { title: /not found/i, heading: /not found/i, content: /This page does not exist/ },
  },
  {
    path: CANCEL_PATH,
    de: { title: /kündigen/i, heading: /kündigen/i, content: /Du kannst deinen Hermes-Vertrag jederzeit kündigen/ },
    en: { title: /cancel/i, heading: /cancel/i, content: /You can cancel your Hermes contract at any time/ },
  },
  ...LEGAL_SUBPAGES,
  {
    path: FORM_PATH,
    asksOnOpening: [PREFILL_FROM_ACCOUNT],
    de: { title: /widerrufen/i, heading: /^Vertrag widerrufen$/, content: /Hiermit widerrufst du deinen Vertrag/ },
    en: { title: /withdraw/i, heading: /^Withdraw from contract$/, content: /You hereby withdraw from your contract/ },
  },
  {
    path: UNDO_PATH,
    de: { title: /rückgängig/i, heading: /^Widerruf rückgängig machen$/, content: /Mit dem Knopf machst du deinen Widerruf rückgängig/ },
    en: { title: /undo/i, heading: /^Undo withdrawal$/, content: /Use the button to undo your withdrawal/ },
  },
  {
    path: SUPPORT_PATH,
    de: { title: /Hilfe/, heading: /Hilfe|helfen/i, content: /Wenn du Hilfe zu Hermes brauchst/ },
    en: { title: /Support|Help/, heading: /help/i, content: /If you need help with Hermes/ },
  },
  {
    path: "/minutenverbrauch",
    asksOnOpening: [MINUTE_USAGE],
    de: { title: /Minutenverbrauch/, heading: /^Minutenverbrauch je Land$/, content: /wie viele Minuten eine Gesprächsminute verbraucht/ },
    en: { title: /Minutes used/, heading: /^Minutes used by country$/, content: /how many minutes one minute of talk time uses/ },
  },
];
const ALL_PAGES = ["/", ...SUBPAGES.map(({ path }) => path)];

const WORDS = {
  de: { cancel: CANCEL_BUTTON_LABEL, withdraw: WIDERRUF_LABEL.de, skip: "Zum Inhalt springen", necessaryOnly: "Nur notwendige", legal: { Impressum: "/impressum", Datenschutz: "/datenschutz", AGB: "/agb" } },
  en: { cancel: CANCEL_BUTTON_LABEL_EN, withdraw: WIDERRUF_LABEL.en, skip: "Skip to content", necessaryOnly: "Necessary only", legal: { Imprint: "/impressum", Privacy: "/datenschutz", Terms: "/agb" } },
};

const WITHDRAWAL = {
  de: { labels: ["Name", "Angabe zum Vertrag (z. B. dein Tarif)", "E-Mail-Adresse"], send: "Widerruf bestätigen", unclear: /keine Bestätigung bekommen/, undo: "Widerruf rückgängig machen", undoFailed: /gerade nicht möglich/ },
  en: { labels: ["Name", "Contract details (e.g. your plan)", "Email address"], send: "Confirm withdrawal", unclear: /did not get a confirmation/, undo: "Undo withdrawal", undoFailed: /not possible right now/ },
};
const TYPED = ["Erika Beispiel", "Hermes Starter", "erika@example.com"];

const GERMAN_CANCEL_FACTS = [
  /zum Ende des laufenden Abrechnungszeitraums/,
  /falls nötig, nach der Anmeldung/,
  /mit dem genauen Termin, zu dem die Kündigung wirkt/,
  /ganz ohne Anmeldung/,
];
const ENGLISH_CANCEL_FACTS = [
  /at the end of the current billing period/,
  /after signing in, if needed/,
  /the exact date on which the cancellation takes effect/,
  /no sign-in needed/,
];

const SUPPORT_LINKS = {
  de: { login: "Melde dich im Kundenbereich an", cancel: "Kündigungsseite" },
  en: { login: "Sign in to your customer area", cancel: "cancellation page" },
};
const ENGLISH_SUPPORT_FACTS = {
  "Hilfe zu einem Anruf mit Datum und Uhrzeit": /include its date and time/,
  "Wortprotokoll spätestens nach 24 Stunden gelöscht": /transcript[^.]*deleted[^.]*24 hours/,
  "Trennen vom KI-Assistenten beendet keinen laufenden Anruf und löscht keine Daten": /does not end a call[^.]*does not delete any data/,
  "Auskunft oder Löschung per E-Mail": /access to or deletion of your data[^.]*kontakt@sundartha\.com/,
  "Kündigen im Kundenbereich oder per E-Mail": /cancel your Hermes contract in your customer area or by email/,
  "verbindlich ist die deutsche Fassung": /binding versions[^.]*in German/,
};
const GERMAN_SUPPORT_FACTS = {
  "Hilfe zu einem Anruf mit Datum und Uhrzeit": /Datum und Uhrzeit/,
  "Wortprotokoll spätestens nach 24 Stunden gelöscht": /Wortprotokoll[^.]*gelöscht[^.]*24 Stunden/,
  "Trennen vom KI-Assistenten beendet keinen laufenden Anruf und löscht keine Daten": /beendet keinen Anruf[^.]*löscht keine Daten/,
  "Auskunft oder Löschung per E-Mail": /Auskunft oder Löschung[^.]*kontakt@sundartha\.com/,
  "Kündigen im Kundenbereich oder per E-Mail": /im Kundenbereich oder per E-Mail kündigen/,
  "verbindlich ist die deutsche Fassung": /Verbindlich ist[^.]*deutsche Fassung/,
};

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
  const parents = withAncestors(element).filter((parent) => !parent.matches("html, body"));
  const scrollsAt = parents.findIndex((parent) => ["auto", "scroll"].includes(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight);
  const reachedByScrolling = (index) => scrollsAt >= 0 && index >= scrollsAt;
  return parents.some((parent, index) => {
    const { overflowX, overflowY } = getComputedStyle(parent);
    const frame = parent.getBoundingClientRect();
    return (overflowX !== "visible" && sticksOut(box, frame, ["left", "right"])) || (overflowY !== "visible" && !reachedByScrolling(index) && sticksOut(box, frame, ["top", "bottom"]));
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

function legalWording() {
  return ["main h1", ".rt-text"].flatMap((part) => linesOf(document.querySelector(part)));
}

function linkSizes() {
  return [...document.querySelectorAll("main a, footer a")].filter(isShown).map((link) => {
    const lines = [...link.getClientRects()];
    return { text: plain(link.innerText), height: Math.max(...lines.map((line) => line.height)) };
  });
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

function nameOf(element) {
  return element.labels?.length ? plain(element.labels[0].innerText) : plain(element.innerText);
}

function focusLook(element) {
  const style = getComputedStyle(element);
  const outline = style.outlineStyle === "none" ? "" : `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`;
  return [outline, style.boxShadow, style.borderColor, style.backgroundColor].join(" / ");
}

function controlsInContent() {
  const main = document.querySelector("main");
  const column = [...main.querySelectorAll("p")].find(isShown).getBoundingClientRect();
  return [...main.querySelectorAll("input, button")].filter(isShown).map((element) => {
    const { left, right, height } = element.getBoundingClientRect();
    const missingWidth = Math.max(Math.abs(left - column.left), Math.abs(right - column.right));
    return { name: nameOf(element), isField: element.matches("input"), missingWidth, height, fontSize: parseFloat(getComputedStyle(element).fontSize), look: focusLook(element) };
  });
}

function focusedControl() {
  const element = document.activeElement;
  const isControl = element.matches("main input, main button");
  return { isControl, name: isControl ? nameOf(element) : "", look: focusLook(element) };
}

const IN_PAGE = [nameOf, focusLook, plain, isShown, linesOf, shownLinks, withAncestors, backgroundOf, groundOf, lookOf, sticksOut, isCutOff, shownTexts, bandOf];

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

function assertLargeEnough(controls, path) {
  for (const { name, isField, height, fontSize } of controls) {
    assert.ok(height >= MIN_TOUCH_PX, `${path}: „${name}“ ist nur ${height} px hoch, nötig sind ${MIN_TOUCH_PX} px`);
    if (!isField) continue;
    assert.ok(fontSize >= MIN_FIELD_FONT_PX, `${path}: Die Schrift im Feld „${name}“ hat nur ${fontSize} px, Handys vergrößern dann beim Tippen die Seite`);
  }
}

function assertFieldsAsWideAsText(controls, path) {
  for (const { name, missingWidth } of controls.filter(({ isField }) => isField)) {
    assert.ok(missingWidth <= 1, `${path}: Das Feld „${name}“ ist nicht so breit wie der Text darüber, Abweichung ${missingWidth} px`);
  }
}

async function tabToFirstControl(tab) {
  for (let stop = 0; stop < MOST_TAB_STOPS; stop += 1) {
    await tab.press("Tab");
    if ((await inPage(tab, focusedControl)).isControl) return;
  }
  assert.fail(`Nach ${MOST_TAB_STOPS} Tabulatortasten ist kein Feld und kein Knopf im Inhalt erreicht`);
}

async function assertFocusShownOn(tab, { name, unfocused }) {
  const focused = await inPage(tab, focusedControl);
  assert.equal(focused.name, name, "Die Tabulatortaste führt nicht der Reihe nach durch die Seite");
  const before = unfocused.find((control) => control.name === name);
  assert.notEqual(focused.look, before.look, `„${name}“ sieht mit Fokus genauso aus wie ohne`);
}

function withdrawalPageTests({ visit, onShared }) {
  for (const { lang, browserLanguage } of LANGUAGES) {
    const words = WITHDRAWAL[lang];
    const { necessaryOnly } = WORDS[lang];

    for (const size of [PHONE, DESKTOP]) {
      for (const [path, names] of [[FORM_PATH, [...words.labels, words.send]], [UNDO_PATH, [words.undo]]]) {
        onShared(`${path} bei ${size.width} px, Browser spricht „${lang}“: Felder und Knöpfe sind groß genug zum Tippen`, { path, ...size, browserLanguage }, async (tab) => {
          const controls = await inPage(tab, controlsInContent);
          assert.deepEqual(controls.map(({ name }) => name), names);
          assertLargeEnough(controls, path);
        });
      }
    }

    onShared(`${FORM_PATH} bei ${PHONE.width} px, Browser spricht „${lang}“: Die Felder sind so breit wie der Text darüber`, { path: FORM_PATH, ...PHONE, browserLanguage }, async (tab) => {
      const controls = await inPage(tab, controlsInContent);
      assert.deepEqual(controls.map(({ name }) => name), [...words.labels, words.send]);
      assertFieldsAsWideAsText(controls, FORM_PATH);
    });

    async function openWithoutCookieCard(tab) {
      await clickButton(tab, "[data-consent-root]", necessaryOnly);
      await tab.reload();
      const unfocused = await inPage(tab, controlsInContent);
      await tabToFirstControl(tab);
      return unfocused;
    }

    async function assertAnswerReadable(tab, { path, answer }) {
      await tab.until("Antwort auf der Seite", `${answer}.test(document.querySelector("main").innerText)`);
      await tab.settle();
      const seen = await inPage(tab, whatIsShown);
      assertNothingCutOff(seen, path);
      assertReadable(seen, path);
      assertLink(seen.contentLinks, { label: CONTACT, href: `mailto:${CONTACT}`, where: "Antwort" });
    }

    test(`${FORM_PATH}, Browser spricht „${lang}“: Nur mit der Tastatur lässt sich der Widerruf ausfüllen und absenden, der Fokus ist zu sehen, die Antwort lesbar`, () =>
      visit(FORM_PATH, { ...PHONE, browserLanguage }, async (tab) => {
        const unfocused = await openWithoutCookieCard(tab);
        for (const [index, name] of words.labels.entries()) {
          await assertFocusShownOn(tab, { name, unfocused });
          await tab.cdp("Input.insertText", { text: TYPED[index] });
          await tab.press("Tab");
        }
        await assertFocusShownOn(tab, { name: words.send, unfocused });
        await tab.press("Enter");
        await assertAnswerReadable(tab, { path: FORM_PATH, answer: words.unclear });
        assert.equal(tab.foreign.filter((url) => url === `${GATEWAY}/api/widerruf`).length, 1, "Es ging nicht genau ein Widerruf an den Server");
      }));

    test(`${UNDO_PATH}, Browser spricht „${lang}“: Der Knopf geht mit der Tastatur, der Fokus ist zu sehen, die Antwort lesbar`, () =>
      visit(UNDO_LINK, { ...PHONE, browserLanguage }, async (tab) => {
        const unfocused = await openWithoutCookieCard(tab);
        await assertFocusShownOn(tab, { name: words.undo, unfocused });
        await tab.press("Enter");
        await assertAnswerReadable(tab, { path: UNDO_PATH, answer: words.undoFailed });
        assert.equal(tab.foreign.filter((url) => url === `${GATEWAY}/api/widerruf/rueckgaengig`).length, 1, "Es ging nicht genau eine Anfrage an den Server");
      }));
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

function legalDocument(slug, lang) {
  return JSON.parse(readFileSync(new URL(`../src/data/legal/${slug}.${lang}.json`, import.meta.url), "utf8"));
}

function assertSameWording(shown, expected, path) {
  const longer = shown.length > expected.length ? shown : expected;
  const index = longer.findIndex((line, position) => shown[position] !== expected[position]);
  if (index < 0) return;
  assert.equal(shown[index], expected[index], `${path}: Der Wortlaut weicht ab Stelle ${index + 1} vom vorgegebenen Text ab`);
}

const ohneAuszeichnung = (line) => line.replace(/^- /, "").replaceAll("**", "");
const absaetzeVon = ({ heading, text }) => [heading, ...text.split("\n").map(ohneAuszeichnung)];

function legalPageTests(onShared) {
  for (const [path, slug] of Object.entries(LEGAL_PAGES)) {
    for (const { lang, browserLanguage } of LANGUAGES) {
      onShared(`${path}, Browser spricht „${lang}“: Der Rechtstext steht vollständig und wortgleich da, nur die Übersetzung nennt sich unverbindlich`, { path, ...DESKTOP, browserLanguage }, async (tab) => {
        const { sectionHeadings } = await inPage(tab, whatIsShown);
        const contentLines = await inPage(tab, legalWording);
        const { title, sections, note = "" } = legalDocument(slug, lang);
        const wording = [title, ...sections.flatMap(absaetzeVon), note].map(plain).filter(Boolean);
        assertSameWording(contentLines.filter((line) => line !== LEGAL_TRANSLATION_NOTICE), wording, path);
        assert.deepEqual(sectionHeadings, sections.map(({ heading }) => plain(heading)), `${path}: Screenreader finden die Abschnitte nicht als Überschriften`);
        const notices = contentLines.filter((line) => line === LEGAL_TRANSLATION_NOTICE).length;
        assert.equal(notices, lang === "en" ? 1 : 0, `${path}: Hinweis „${LEGAL_TRANSLATION_NOTICE}“ steht ${notices}-mal da`);
      });
    }
  }
}

const KEY_SECTIONS = {
  "/datenschutz": { de: "Deine Rechte", en: "Your rights" },
  "/agb": { de: "Haftung", en: "Liability" },
};

function tableOfContentsTests(visit) {
  for (const [path, headings] of Object.entries(KEY_SECTIONS)) {
    for (const { lang, browserLanguage } of LANGUAGES) {
      for (const size of [PHONE, DESKTOP]) {
        test(`${path} bei ${size.width} px, Browser spricht „${lang}“: Das Inhaltsverzeichnis führt zum Abschnitt „${headings[lang]}“`, () =>
          visit(path, { ...size, browserLanguage, reducedMotion: true }, async (tab) => {
            const heading = headings[lang];
            await clickButton(tab, "[data-consent-root]", WORDS[lang].necessaryOnly);
            const entry = `[...document.querySelectorAll("main details a")].find((link) => link.checkVisibility() && link.innerText.trim() === ${JSON.stringify(heading)})`;
            if (size === PHONE) await tab.clickOn("Inhalt", `document.querySelector("main summary")`);
            await tab.clickOn(heading, entry);
            await tab.until(`Die Überschrift „${heading}“ steht oben im Fenster`, `(() => {
              const heading = [...document.querySelectorAll("main h2")].find((candidate) => candidate.checkVisibility() && candidate.innerText.trim() === ${JSON.stringify(heading)});
              const { top, bottom } = heading.getBoundingClientRect();
              return top >= 0 && bottom <= innerHeight / 2;
            })()`);
          }));
      }
    }
  }
}

const LAPTOP = Object.freeze({ width: 1366, height: 650 });
const FULL_SCREEN = Object.freeze({ width: 1440, height: 900 });
const HALF_SCREEN = Object.freeze({ width: 803, height: 1000 });
const WIDER_THAN_HALF = Object.freeze({ width: 1144, height: 997 });
const WIDER_THAN_HALF_AND_LOWER = Object.freeze({ width: 1028, height: 896 });
const TABLET_SIDEWAYS = Object.freeze({ width: 1194, height: 752 });
const TABLET_UPRIGHT = Object.freeze({ width: 1032, height: 1294 });
const WINDOWS = Object.freeze([LAPTOP, FULL_SCREEN, HALF_SCREEN, WIDER_THAN_HALF, WIDER_THAN_HALF_AND_LOWER, TABLET_SIDEWAYS, TABLET_UPRIGHT]);

const PAST_THE_EDGE = `(() => {
  const lowestVisible = (element) => Math.min(innerHeight, element.closest("details")?.parentElement.getBoundingClientRect().bottom ?? innerHeight);
  const isPast = (element) => element.checkVisibility() && Math.floor(element.getBoundingClientRect().bottom) > lowestVisible(element);
  const parts = ["main .rt-blatt", "main details[open] a", "footer a", "footer button", ...(location.pathname === "/impressum" ? ["main .rt-blatt p", "main .rt-blatt h2"] : [])];
  return parts.flatMap((part) => [...document.querySelectorAll(part)].filter(isPast).map((element) => element.innerText.slice(0, 40)));
})()`;

const HIDDEN_IMPRINT_LINES = `(() => {
  const sheet = document.querySelector("main .rt-text").getBoundingClientRect();
  return [...document.querySelectorAll("main .rt-text :is(h2, p)")]
    .filter((line) => line.checkVisibility() && line.getBoundingClientRect().bottom > sheet.bottom)
    .map((line) => line.innerText.slice(0, 40));
})()`;

const LAPTOP_BROWSER = Object.freeze({ width: 1280, height: 720 });
const LOW_LAPTOP_BROWSER = Object.freeze({ width: 1280, height: 650 });

const COOKIE_QUESTION_OPEN = `Boolean(document.querySelector("[data-consent-root]")?.checkVisibility({ opacityProperty: true, visibilityProperty: true }))`;
const SHOWN_ENTRIES = `[...document.querySelectorAll("main details[open] a")].filter((entry) => entry.checkVisibility())`;

const CUT_OFF_ENTRIES = `${SHOWN_ENTRIES}.filter((entry) => {
  const words = document.createRange();
  words.selectNodeContents(entry);
  const lastLine = () => [...words.getClientRects()].at(-1);
  const scrollOnlyThePageTo = (top) => scrollTo({ top, behavior: "instant" });
  scrollOnlyThePageTo(scrollY + lastLine().bottom - innerHeight / 2);
  const { left, bottom } = lastLine();
  return !entry.contains(document.elementFromPoint(left + 2, bottom - 1));
}).map((entry) => entry.innerText.trim())`;

const PAGE_AND_FOOTER_END = `({ page: document.documentElement.scrollHeight, footer: Math.round(document.querySelector("footer").getBoundingClientRect().bottom + scrollY) })`;

const WING_OVER_BORDER_PX = `(() => {
  const wing = document.querySelector("main .titelband > img");
  if (!wing.checkVisibility()) return 0;
  return Math.max(0, Math.round(wing.getBoundingClientRect().bottom - document.querySelector("main > .borte").getBoundingClientRect().top));
})()`;

const PUNCTUATION_ALONE_AFTER_LINK = `[...document.querySelectorAll("main .rt-text a")].filter((link) => link.checkVisibility()).flatMap((link) => {
  const next = link.nextSibling;
  if (next?.nodeType !== Node.TEXT_NODE || !/^[;,.:)]/.test(next.data)) return [];
  const mark = document.createRange();
  mark.setStart(next, 0);
  mark.setEnd(next, 1);
  return mark.getBoundingClientRect().top >= [...link.getClientRects()].at(-1).bottom ? [link.innerText + next.data[0]] : [];
})`;

const LINES_SHORT_OF_THE_RIGHT_EDGE = `[...document.querySelectorAll("main .rt-text .rechtstext :is(p, li)")].filter((text) => text.checkVisibility()).flatMap((text) => {
  const words = document.createRange();
  words.selectNodeContents(text);
  const ends = new Map();
  for (const { bottom, right } of words.getClientRects()) {
    const line = [...ends.keys()].find((other) => Math.abs(other - bottom) < 8) ?? bottom;
    ends.set(line, Math.max(ends.get(line) ?? 0, right));
  }
  const edge = text.getBoundingClientRect().right;
  return [...ends.values()].slice(0, -1).filter((end) => Math.abs(edge - end) > 1).map((end) => Math.round(edge - end) + " px: " + text.innerText.slice(0, 40));
})`;

function lineBreakTests(visit) {
  for (const path of ["/agb", "/datenschutz"]) {
    for (const { size, browserLanguage } of [{ size: { width: 402, height: 714 }, browserLanguage: "de-DE" }, { size: FULL_SCREEN, browserLanguage: "en-US" }]) {
      test(`${path} bei ${size.width} px, Browser spricht „${browserLanguage}“: Jede volle Zeile endet genau an der rechten Kante`, () =>
        visit(path, { ...size, browserLanguage }, async (tab) => {
          assert.deepEqual(await tab.evaluate(LINES_SHORT_OF_THE_RIGHT_EDGE), []);
        }));
    }
  }

  for (const { width, browserLanguage } of [{ width: 402, browserLanguage: "de-DE" }, { width: 320, browserLanguage: "en-US" }]) {
    test(`/agb bei ${width} px, Browser spricht „${browserLanguage}“: Hinter einer Adresse rutscht kein Satzzeichen allein in die nächste Zeile`, () =>
      visit("/agb", { width, height: 714, browserLanguage }, async (tab) => {
        assert.deepEqual(await tab.evaluate(PUNCTUATION_ALONE_AFTER_LINK), []);
      }));
  }
}

const PHONE_UPRIGHT = Object.freeze({ width: 402, height: 714 });
const WIDEST_GAP_PX = 28;
const CALM_GAP_PX = 15;
const MOST_RESTLESS_PERCENT = 3;
const PHONE_WIDTHS = [{ width: 336 }, { width: 360 }, { width: 400 }, { width: 404 }, { width: 440 }];
const PERCENT = 100;

function widestGapPerLine() {
  const invisible = ["\u00AD", "\u200B"];
  const justified = [...document.querySelectorAll(".rechtstext :is(p, li)")].filter((text) => text.checkVisibility() && getComputedStyle(text).textAlign === "justify");
  return justified.flatMap((text) => {
    const lines = [];
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    const letter = document.createRange();
    let previous = null;
    let afterSpace = false;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      for (let index = 0; index < node.length; index += 1) {
        const sign = node.data[index];
        if (invisible.includes(sign)) continue;
        if (/\s/.test(sign)) {
          afterSpace = true;
          continue;
        }
        letter.setStart(node, index);
        letter.setEnd(node, index + 1);
        const { left, right } = letter.getBoundingClientRect();
        if (!previous || left < previous.left) lines.push({ text: "", gap: 0 });
        else if (afterSpace) {
          lines.at(-1).gap = Math.max(lines.at(-1).gap, left - previous.right);
          lines.at(-1).text += " ";
        }
        lines.at(-1).text += sign;
        previous = { left, right };
        afterSpace = false;
      }
    }
    return lines.filter((line) => line.text.includes(" "));
  });
}

function splitAbbreviations() {
  const lettersBefore = 25;
  const shown = [...document.querySelectorAll(".rechtstext :is(p, li)")].filter((text) => text.checkVisibility());
  const found = shown.flatMap((text) => {
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    const places = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      for (const { index, 0: word } of node.data.matchAll(/D\u00AD?S\u00AD?G\u00AD?V\u00AD?O/g)) {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + word.length);
        const tops = new Set([...range.getClientRects()].map(({ top }) => Math.round(top)));
        places.push({ around: node.data.slice(Math.max(0, index - lettersBefore), index + word.length), lines: tops.size });
      }
    }
    return places;
  });
  return { count: found.length, split: found.filter(({ lines }) => lines > 1).map(({ around }) => around) };
}

const ADDRESSES_IN_LEGAL_TEXTS = [
  "+49 173 7252163 → tel:+491737252163",
  "+49 176 23921591 → tel:+4917623921591",
  "https://sundartha.com/minutenverbrauch → https://sundartha.com/minutenverbrauch",
  "https://sundartha.com/widerruf → https://sundartha.com/widerruf",
  "kontakt@sundartha.com → mailto:kontakt@sundartha.com",
];

const ADDRESSES_SHOWN = `[...document.querySelectorAll(".rechtstext a")].filter((link) => link.checkVisibility())
  .map((link) => link.textContent.replaceAll("\\u00AD", "·") + " → " + link.getAttribute("href"))`;

const LONG_WORD = "Datenschutzniveau";
const PARAGRAPH_WITH_LONG_WORD = `[...document.querySelectorAll(".rechtstext :is(p, li)")]
  .find((text) => text.checkVisibility() && text.textContent.replaceAll("\\u00AD", "").includes(${JSON.stringify(LONG_WORD)}))`;

async function pressEditingKey(tab, { key, code, windowsVirtualKeyCode, command }) {
  const stroke = { key, code, windowsVirtualKeyCode, modifiers: 2 };
  await tab.cdp("Input.dispatchKeyEvent", { ...stroke, type: "keyDown", commands: [command] });
  await tab.cdp("Input.dispatchKeyEvent", { ...stroke, type: "keyUp" });
}

async function copyAndPaste(tab, element) {
  await tab.evaluate(`getSelection().selectAllChildren(${element})`);
  await pressEditingKey(tab, { key: "c", code: "KeyC", windowsVirtualKeyCode: 67, command: "copy" });
  await tab.evaluate(`(() => {
    const field = document.createElement("textarea");
    field.id = "eingefuegt";
    document.body.append(field);
    field.focus();
  })()`);
  await pressEditingKey(tab, { key: "v", code: "KeyV", windowsVirtualKeyCode: 86, command: "paste" });
  await tab.until("Der kopierte Text ist eingefügt", `document.querySelector("#eingefuegt").value !== ""`);
  return tab.evaluate(`document.querySelector("#eingefuegt").value`);
}

function syllableTests(visit) {
  for (const { lang, browserLanguage } of LANGUAGES) {
    test(`Impressum, Datenschutz und AGB am Handy (402 px), Browser spricht „${lang}“: Keine Wortlücke ist über ${WIDEST_GAP_PX} px, höchstens ${MOST_RESTLESS_PERCENT} von 100 Zeilen haben eine über ${CALM_GAP_PX} px`, async () => {
      const lines = [];
      for (const path of Object.keys(LEGAL_PAGES)) {
        const measured = await visit(path, { ...PHONE_UPRIGHT, browserLanguage }, (tab) => tab.evaluate(`(${widestGapPerLine})()`));
        assert.ok(measured.length > 0, `${path}: keine Zeile im Blocksatz gefunden, der Test misst nichts`);
        lines.push(...measured.map((line) => ({ ...line, path })));
      }
      const over = (limit) => lines.filter(({ gap }) => gap > limit).map(({ path, text, gap }) => `${path}: ${gap.toFixed(1)} px in „${text}“`);
      assert.deepEqual(over(WIDEST_GAP_PX), [], `Wortlücken über ${WIDEST_GAP_PX} px:\n${over(WIDEST_GAP_PX).join("\n")}`);
      const restless = over(CALM_GAP_PX);
      const percent = (restless.length / lines.length) * PERCENT;
      assert.ok(percent <= MOST_RESTLESS_PERCENT, `${restless.length} von ${lines.length} Zeilen (${percent.toFixed(1)} %) haben eine Lücke über ${CALM_GAP_PX} px, erlaubt sind ${MOST_RESTLESS_PERCENT} %:\n${restless.join("\n")}`);
    });

    test(`Impressum, Datenschutz und AGB, Browser spricht „${lang}“: Mail- und Webadressen und Telefonnummern stehen ohne Trennstelle da und führen ans richtige Ziel`, async () => {
      const shown = [];
      for (const path of Object.keys(LEGAL_PAGES)) {
        shown.push(...(await visit(path, { ...PHONE_UPRIGHT, browserLanguage }, (tab) => tab.evaluate(ADDRESSES_SHOWN))));
      }
      assert.deepEqual([...new Set(shown)].sort(), ADDRESSES_IN_LEGAL_TEXTS);
    });
  }

  for (const { width } of PHONE_WIDTHS) {
    test(`/datenschutz bei ${width} px: „DSGVO“ steht immer ganz in einer Zeile`, () =>
      visit("/datenschutz", { ...PHONE_UPRIGHT, width, browserLanguage: "de-DE" }, async (tab) => {
        const { count, split } = await tab.evaluate(`(${splitAbbreviations})()`);
        assert.ok(count > 0, "Kein „DSGVO“ auf der Seite gefunden, der Test misst nichts");
        assert.deepEqual(split, [], `Hier ist „DSGVO“ auf zwei Zeilen verteilt: ${split.join(" | ")}`);
      }));
  }

  test("/datenschutz: Wer einen Absatz kopiert und einfügt, bekommt genau den Wortlaut ohne unsichtbare Trennzeichen", () =>
    visit("/datenschutz", { ...PHONE_UPRIGHT, browserLanguage: "de-DE" }, async (tab) => {
      const wording = legalDocument("privacy", "de").sections.flatMap(absaetzeVon).find((line) => line.includes(LONG_WORD));
      const pasted = await copyAndPaste(tab, PARAGRAPH_WITH_LONG_WORD);
      assert.equal(pasted.replaceAll("\u00AD", "·").replace(/\s+/g, " ").trim(), wording);
    }));

  test(`/datenschutz: Die Suche im Browser findet „${LONG_WORD}“ im Text`, () =>
    visit("/datenschutz", { ...PHONE_UPRIGHT, browserLanguage: "de-DE" }, async (tab) => {
      assert.equal(await tab.evaluate(`window.find(${JSON.stringify(LONG_WORD)})`), true, `Die Suche findet „${LONG_WORD}“ nicht`);
      assert.equal(await tab.evaluate(`${PARAGRAPH_WITH_LONG_WORD}.contains(getSelection().anchorNode)`), true, "Die Fundstelle liegt nicht im Absatz mit dem Wort");
    }));
}

function openCookieQuestionTests(visit) {
  for (const path of ["/agb", "/datenschutz"]) {
    for (const { lang, browserLanguage } of LANGUAGES) {
      for (const size of [LAPTOP_BROWSER, LOW_LAPTOP_BROWSER, WIDER_THAN_HALF]) {
        test(`${path} bei ${size.width} × ${size.height} px, Browser spricht „${lang}“: Neben der offenen Cookie-Frage ist jeder Eintrag des Inhaltsverzeichnisses ganz zu lesen`, () =>
          visit(path, { ...size, browserLanguage }, async (tab) => {
            await tab.until("Die Cookie-Frage ist offen", COOKIE_QUESTION_OPEN);
            await tab.until("Das Inhaltsverzeichnis ist aufgeklappt", `${SHOWN_ENTRIES}.length > 0`);
            await tab.settle();
            assert.deepEqual(await tab.evaluate(CUT_OFF_ENTRIES), [], `${path}: Diese Einträge sind unten abgeschnitten, auch wenn man die Seite scrollt`);
          }));
      }
    }
  }

  for (const path of Object.keys(LEGAL_PAGES)) {
    for (const { lang, browserLanguage } of LANGUAGES) {
      test(`${path} bei 1280 × 720 px, Browser spricht „${lang}“: Nach der Antwort auf die Cookie-Frage füllt die Seite bis zum Ende des Fußes genau das Fenster`, () =>
        visit(path, { ...LAPTOP_BROWSER, browserLanguage }, async (tab) => {
          await clickButton(tab, "[data-consent-root]", WORDS[lang].necessaryOnly);
          await tab.until("Die Cookie-Frage ist zu", `!${COOKIE_QUESTION_OPEN}`);
          await tab.settle();
          assert.deepEqual(await tab.evaluate(PAGE_AND_FOOTER_END), { page: 720, footer: 720 }, `${path}: Seite und Fuß enden nicht am unteren Rand des Fensters`);
        }));
    }
  }
}

function windowFitTests(visit) {
  for (const path of Object.keys(LEGAL_PAGES)) {
    for (const { lang, browserLanguage } of LANGUAGES) {
      for (const size of WINDOWS) {
        test(`${path} bei ${size.width} × ${size.height} px, Browser spricht „${lang}“: Bogen, Inhaltsverzeichnis und Fuß stehen ohne Scrollen ganz im Fenster`, () =>
          visit(path, { ...size, browserLanguage }, async (tab) => {
            await clickButton(tab, "[data-consent-root]", WORDS[lang].necessaryOnly);
            await tab.until("Bogen, Inhaltsverzeichnis und Fuß enden im Fenster", `${PAST_THE_EDGE}.length === 0`).catch(() => null);
            assert.deepEqual(await tab.evaluate(PAST_THE_EDGE), [], `${path}: ragt unten aus dem Fenster`);
          }));
      }
    }
  }

  for (const { lang, browserLanguage } of LANGUAGES) {
    for (const size of WINDOWS) {
      test(`/impressum bei ${size.width} × ${size.height} px, Browser spricht „${lang}“: Alle Angaben stehen ohne Scrollen auf dem Bogen, der Flügel verdeckt die Borte nicht`, () =>
        visit("/impressum", { ...size, browserLanguage }, async (tab) => {
          await clickButton(tab, "[data-consent-root]", WORDS[lang].necessaryOnly);
          await tab.until("Alle Angaben stehen auf dem Bogen", `${HIDDEN_IMPRINT_LINES}.length === 0`).catch(() => null);
          assert.deepEqual(await tab.evaluate(HIDDEN_IMPRINT_LINES), [], "Diese Angaben sieht man erst nach dem Scrollen");
          assert.equal(await tab.evaluate(WING_OVER_BORDER_PX), 0, "So viele Pixel ragt der Flügel über die Borte");
        }));
    }
  }

  for (const size of [PHONE, WIDER_THAN_HALF, TABLET_SIDEWAYS]) {
    test(`/minutenverbrauch bei ${size.width} px: Der Flügel verdeckt die Borte nicht`, () =>
      visit("/minutenverbrauch", { ...size, browserLanguage: "de-DE" }, async (tab) => {
        assert.equal(await tab.evaluate(WING_OVER_BORDER_PX), 0, "So viele Pixel ragt der Flügel über die Borte");
      }));
  }

  test("/agb am Rechner: „Weiterlesen“ führt bis zum letzten Abschnitt und verschwindet dort", () =>
    visit("/agb", { ...FULL_SCREEN, browserLanguage: "de-DE", reducedMotion: true }, async (tab) => {
      const button = `document.querySelector("main .rt-weiter")`;
      await clickButton(tab, "[data-consent-root]", WORDS.de.necessaryOnly);
      await tab.clickOn("Änderung dieser Bedingungen", `[...document.querySelectorAll("main details a")].find((link) => link.checkVisibility() && link.innerText.trim() === "Änderung dieser Bedingungen")`);
      await tab.clickOn("Weiterlesen", button);
      await tab.until("„Weiterlesen“ ist weg, der letzte Absatz steht im Fenster", `(() => {
        const last = [...document.querySelectorAll("main .rt-blatt p")].filter((line) => line.checkVisibility()).at(-1);
        return !${button}.checkVisibility({ visibilityProperty: true }) && last.getBoundingClientRect().bottom <= innerHeight;
      })()`);
    }));
}

function cancelPageTests({ look, onShared }, origin) {
  onShared(`${CANCEL_PATH} nennt auf Deutsch Frist, Weg im Kundenbereich und Weg per E-Mail ohne Anmeldung`, { path: CANCEL_PATH, ...DESKTOP, browserLanguage: "de-DE" }, async (tab) => {
    const { content } = await inPage(tab, whatIsShown);
    for (const fact of GERMAN_CANCEL_FACTS) assert.match(content, fact);
  });

  onShared(`${CANCEL_PATH} nennt auf Englisch Frist, Weg im Kundenbereich und Weg per E-Mail ohne Anmeldung`, { path: CANCEL_PATH, ...DESKTOP, browserLanguage: "en-US" }, async (tab) => {
    const { content } = await inPage(tab, whatIsShown);
    for (const fact of ENGLISH_CANCEL_FACTS) assert.match(content, fact);
  });

  for (const { lang, browserLanguage } of LANGUAGES) {
    onShared(`${CANCEL_PATH}, Browser spricht „${lang}“: Der Knopf führt zur Kündigung im Kundenbereich, daneben steht die E-Mail-Adresse`, { path: CANCEL_PATH, ...PHONE, browserLanguage }, async (tab) => {
      const { contentLinks } = await inPage(tab, whatIsShown);
      assertLink(contentLinks, { label: WORDS[lang].cancel, href: CANCEL_IN_CUSTOMER_AREA, where: "Inhalt" });
      assertLink(contentLinks, { label: CONTACT, href: `mailto:${CONTACT}`, where: "Inhalt" });
    });
  }

  test("„Verträge hier kündigen“ im Fuß öffnet ohne Anmeldung eine Seite mit dem Kündigungsknopf", async () => {
    const german = { ...PHONE, browserLanguage: "de-DE" };
    const { footerLinks } = await look(UNKNOWN_ADDRESS, german);
    const target = new URL(footerLinks.find(({ text }) => text === CANCEL_BUTTON_LABEL).href);
    assert.equal(target.origin, origin(), "Der Verweis verlässt die Website und führt in die Anmeldung");
    const { contentLinks } = await look(target.pathname, german);
    assertLink(contentLinks, { label: CANCEL_BUTTON_LABEL, href: CANCEL_IN_CUSTOMER_AREA, where: target.pathname });
  });
}

function supportPageTests(onShared, origin) {
  onShared(`${SUPPORT_PATH} beantwortet auf Englisch sechs Fragen zur Hilfe`, { path: SUPPORT_PATH, ...DESKTOP, browserLanguage: "en-US" }, async (tab) => {
    const { content } = await inPage(tab, whatIsShown);
    const missing = Object.keys(ENGLISH_SUPPORT_FACTS).filter((fact) => !ENGLISH_SUPPORT_FACTS[fact].test(content));
    assert.deepEqual(missing, [], `Auf ${SUPPORT_PATH} fehlt auf Englisch: ${missing.join(" | ")}`);
  });

  onShared(`${SUPPORT_PATH} beantwortet auf Deutsch sechs Fragen zur Hilfe`, { path: SUPPORT_PATH, ...DESKTOP, browserLanguage: "de-DE" }, async (tab) => {
    const { content } = await inPage(tab, whatIsShown);
    const missing = Object.keys(GERMAN_SUPPORT_FACTS).filter((fact) => !GERMAN_SUPPORT_FACTS[fact].test(content));
    assert.deepEqual(missing, [], `Auf ${SUPPORT_PATH} fehlt auf Deutsch: ${missing.join(" | ")}`);
  });

  for (const { lang, browserLanguage } of LANGUAGES) {
    onShared(`${SUPPORT_PATH}, Browser spricht „${lang}“: Die Verweise im Text führen zu E-Mail, Anmeldung, Kündigung und den Rechtstexten`, { path: SUPPORT_PATH, ...PHONE, browserLanguage }, async (tab) => {
      const { contentLinks } = await inPage(tab, whatIsShown);
      const where = `${SUPPORT_PATH}, Inhalt`;
      const { login, cancel } = SUPPORT_LINKS[lang];
      assertLink(contentLinks, { label: CONTACT, href: `mailto:${CONTACT}`, where });
      assertLink(contentLinks, { label: login, href: `${GATEWAY}/auth/login`, where });
      assertLink(contentLinks, { label: cancel, href: `${origin()}${CANCEL_PATH}`, where });
      for (const [label, target] of Object.entries(WORDS[lang].legal)) {
        assertLink(contentLinks, { label, href: `${origin()}${target}`, where });
      }
    });
  }
}

function readingTests(onShared, page, origin) {
  const { path, asksOnOpening = [] } = page;
  for (const size of [PHONE, DESKTOP]) {
    for (const language of LANGUAGES) {
      const { lang, browserLanguage } = language;
      const situation = `${path} bei ${size.width} px, Browser spricht „${lang}“`;
      const opened = { path, ...size, browserLanguage };

      onShared(`${situation}: vollständig lesbar, Überschrift im Band über die ganze Breite`, opened, async (tab) => {
        const seen = await inPage(tab, whatIsShown);
        assertNothingCutOff(seen, path);
        assertReadable(seen, path);
        assertHeadingBand(seen, path);
      });

      onShared(`${situation}: Titel, Überschrift und Inhalt stehen nur in dieser Sprache da`, opened, async (tab) => {
        assertOnlyInLanguage(await inPage(tab, whatIsShown), page, language);
      });

      onShared(`${situation}: Im Fuß stehen Rechtstexte, Kündigen und Widerruf`, opened, async (tab) => {
        const { footerLinks } = await inPage(tab, whatIsShown);
        const where = `${path}, Fuß`;
        assertLink(footerLinks, { label: WORDS[lang].cancel, href: `${origin()}${CANCEL_PATH}`, where });
        assertLink(footerLinks, { label: WORDS[lang].withdraw, href: `${origin()}${WITHDRAW_PATH}`, where });
        for (const [label, target] of Object.entries(WORDS[lang].legal)) {
          assertLink(footerLinks, { label, href: `${origin()}${target}`, where });
        }
      });

      onShared(`${situation}: Die Seite hält die Content-Security-Policy ein`, opened, async (tab) => {
        assert.deepEqual(await tab.violations(), [], `${path} verstößt gegen die Content-Security-Policy aus render.yaml`);
      });

      onShared(`${situation}: Beim Öffnen fragt die Seite keine unerwartete fremde Adresse an`, opened, (tab) => {
        assert.deepEqual(tab.foreign, asksOnOpening, `${path} fragt beim Öffnen andere Adressen an als erlaubt`);
      });
    }
  }
}

function secondAddressTests(distDir) {
  for (const [second, first] of Object.entries(SECOND_ADDRESSES)) {
    test(`${second} zeigt dieselbe Seite wie ${first}, nur Hauptadresse und Suchmaschinen-Hinweis weichen ab`, () => {
      const partsOf = (path) => readFileSync(join(distDir(), path, "index.html"), "utf8").split(/(?=<)/).filter((part) => !DIFFERS_PER_ADDRESS.test(part));
      assertSameWording(partsOf(second), partsOf(first), second);
    });
  }
}

describe("Unterseiten im Browser", { skip: SKIP }, () => {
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

  async function openPage({ path, ...options }) {
    const tab = await browser.openTab(options);
    assert.equal(await tab.open(path), statusExpectedAt(path.split("#")[0]), `Die gebaute Website hat keine Seite ${path}`);
    return tab;
  }

  async function visit(path, options, check) {
    const tab = await openPage({ path, ...options });
    try {
      return await check(tab);
    } finally {
      await tab.close();
    }
  }

  const look = (path, options) => visit(path, options, (tab) => inPage(tab, whatIsShown));
  const { onShared, describePages } = sharedPages(openPage);

  for (const page of SUBPAGES) {
    const { path } = page;
    readingTests(onShared, page, () => server.origin);

    onShared(`${path} auf dem Handy: Jeder Verweis im Inhalt und im Fuß ist mindestens ${MIN_LINK_PX} px hoch`, { path, ...PHONE, browserLanguage: "en-US" }, async (tab) => {
      const links = await inPage(tab, linkSizes);
      assert.ok(links.length > 0, `${path}: Kein Verweis zu sehen, der Test misst nichts`);
      const tooSmall = links.filter(({ height }) => height < MIN_LINK_PX).map(({ text, height }) => `„${text}“ ${Math.round(height)} px`);
      assert.deepEqual(tooSmall, [], `${path}: zu kleine Verweise`);
    });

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

  for (const path of ALL_PAGES) {
    for (const { lang, browserLanguage } of LANGUAGES) {
      const { skip, necessaryOnly } = WORDS[lang];
      test(`${path}, Browser spricht „${lang}“: Die erste Tabulatortaste zeigt „${skip}“, Enter führt zum Inhalt`, () =>
        visit(path, { ...PHONE, browserLanguage }, async (tab) => {
          await clickButton(tab, "[data-consent-root]", necessaryOnly);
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

  legalPageTests(onShared);
  tableOfContentsTests(visit);
  openCookieQuestionTests(visit);
  windowFitTests(visit);
  lineBreakTests(visit);
  syllableTests(visit);
  withdrawalPageTests({ visit, onShared });
  cancelPageTests({ look, onShared }, () => server.origin);
  supportPageTests(onShared, () => server.origin);
  secondAddressTests(() => site.distDir);
  describePages();
});
