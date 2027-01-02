import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { sharedPages } from "./gemeinsame-seite.js";
import { clickByText, findChrome, isShown, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { chooseLanguage } from "./startseite-im-browser.js";

const HOME = "/";
const SUBPAGE = "/kuendigen/";
const PAGE_SCRIPTS = /astro_type_script/;
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 844 });
const SIZES = [{ width: 320, height: 454 }, { width: 320, height: 568 }, { width: 390, height: 664 }, PHONE, { width: 768, height: 1024 }, { width: 1024, height: 768 }, { width: 1440, height: 900 }, { width: 667, height: 375 }, { width: 844, height: 390 }];
const SMALL_PHONES = [{ width: 320, height: 568 }, { width: 360, height: 640 }, { width: 375, height: 553 }];
const ALL_THREE = [{ width: 1800, height: 1043 }, { width: 900, height: 1043 }, PHONE];
const SMALLEST_SHARE_OF_PHONE = 0.9;
const LANGUAGES = Object.freeze({ en: "Connect your assistant", de: "Assistenten verbinden" });
const ANSWERS = Object.freeze(["Necessary only", "Accept all"]);

function placeOf(element) {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return { left, top, right, bottom };
}

function buttonOnStart(label) {
  return [...document.querySelectorAll("#top button")].find((candidate) => shownText(candidate) === label);
}

function questionAndRest(mainButton) {
  const inWindow = ({ top, bottom }) => top >= 0 && bottom <= innerHeight + 1;
  const question = placeOf(document.querySelector("[data-consent-root]"));
  const parts = {
    Überschrift: placeOf(document.querySelector("h1")),
    Knopf: placeOf(buttonOnStart(mainButton)),
    Telefon: placeOf(document.querySelector(".telefon")),
    "Anmelden": placeOf(document.querySelector("header a:last-of-type")),
  };
  const covered = ({ left, top, right, bottom }) => Math.min(right, question.right) - Math.max(left, question.left) > 1 && Math.min(bottom, question.bottom) - Math.max(top, question.top) > 1;
  return { fullyInWindow: inWindow(question), covered: Object.keys(parts).filter((name) => covered(parts[name])) };
}

function looksOf(labels) {
  const buttons = [...document.querySelectorAll("[data-consent-root] button")].filter(isShown);
  return labels.map((label) => {
    const button = buttons.find((candidate) => shownText(candidate) === label);
    const { width, height } = button.getBoundingClientRect();
    const { color, backgroundColor, borderTopWidth, fontSize, fontWeight } = getComputedStyle(button);
    return { height: Math.round(height), width: Math.round(width), color, backgroundColor, borderTopWidth, fontSize, fontWeight };
  });
}

function signCoversPhone() {
  const sign = [...document.querySelectorAll("main b")].find((element) => shownText(element) === "GAIUS JULIUS CAESAR" && isShown(element));
  return sign !== undefined && placeOf(sign).left < placeOf(document.querySelector(".telefon")).right;
}

function settingsPlace() {
  const { top, bottom } = placeOf([...document.querySelectorAll("[data-consent-root] button")].find((button) => shownText(button) === "Einstellungen"));
  const neighbour = placeOf(document.querySelector("[data-consent-root] p a"));
  return { besideLink: neighbour.top < bottom && neighbour.bottom > top };
}

function stage() {
  const cleopatra = [...document.querySelectorAll("figcaption")].find((element) => shownText(element) === "Cleopatra VII");
  return { voice: cleopatra !== undefined && isShown(cleopatra), phoneHeight: Math.round(document.querySelector(".telefon").getBoundingClientRect().height) };
}

function settingsInFooter() {
  const root = document.querySelector("[data-consent-root]");
  const { left, top, right, bottom } = placeOf(root);
  const others = [...document.querySelectorAll("main :is(h2, p, a, button), footer :is(a, button, p)")].filter((element) => isShown(element) && !root.contains(element));
  const covers = (element) => {
    const other = placeOf(element);
    return Math.min(right, other.right) - Math.max(left, other.left) > 1 && Math.min(bottom, other.bottom) - Math.max(top, other.top) > 1;
  };
  return { inWindow: top >= 0 && bottom <= innerHeight, covered: others.filter(covers).map(shownText) };
}

function placesOnPage() {
  const top = (selector) => Math.round(document.querySelector(selector).getBoundingClientRect().top);
  return { "Cookie-Frage": top("[data-consent-root]"), Überschrift: top("h1"), Hauptteil: top("main") };
}

function questionOnDesktop() {
  const quote = document.createRange();
  quote.selectNodeContents(document.querySelector("#consent-zitat"));
  const [privacy, settings] = ["Datenschutz", "Einstellungen"].map((label) => placeOf([...document.querySelectorAll("[data-consent-root] :is(a, button)")].find((element) => shownText(element) === label)));
  return {
    linesOfQuestion: new Set([...quote.getClientRects()].map(({ bottom }) => Math.round(bottom))).size,
    linksSideBySide: settings.left >= privacy.right && settings.top < privacy.bottom,
  };
}

const inPage = (call) => `(() => { ${[isShown, shownText, placeOf, buttonOnStart, questionAndRest, looksOf, signCoversPhone, settingsPlace, stage, settingsInFooter, placesOnPage, questionOnDesktop].map(String).join("\n")} return ${call}; })()`;
const QUESTION_SHOWN = inPage(`isShown(document.querySelector("[data-consent-root]"))`);
const SETTINGS_SHOWN = inPage(`isShown(document.querySelector("[data-consent-prefs]"))`);

async function click(tab, label) {
  assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", label)), `In der Cookie-Frage fehlt der Knopf „${label}“`);
  await tab.settle();
}

describe("Cookie-Frage beim ersten Besuch", { skip: SKIP }, () => {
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

  async function openHome(size) {
    const tab = await browser.openTab(size);
    assert.equal(await tab.open(HOME), HTTP_OK, "Die gebaute Website hat keine Startseite");
    return tab;
  }

  async function inTab(size, visit) {
    const tab = await openHome(size);
    try {
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  const { onShared, describePages } = sharedPages(openHome);

  const unanswered = (name, { size, lang }, check) =>
    onShared(name, size, async (tab) => {
      await chooseLanguage(tab, lang);
      await check(tab);
    });

  for (const size of SIZES) {
    for (const [lang, mainButton] of Object.entries(LANGUAGES)) {
      unanswered(`${size.width}×${size.height}, ${lang}: Die Frage steht ganz im ersten Bild und verdeckt weder Überschrift, Knopf, Telefon noch „Anmelden“`, { size, lang }, async (tab) => {
        assert.ok(await tab.evaluate(inPage(`Boolean(buttonOnStart(${JSON.stringify(mainButton)}))`)), `Im Startbild fehlt der Knopf „${mainButton}“`);
        assert.deepEqual(await tab.evaluate(inPage(`questionAndRest(${JSON.stringify(mainButton)})`)), { fullyInWindow: true, covered: [] });
      });
    }
  }

  for (const size of SMALL_PHONES) {
    unanswered(`${size.width}×${size.height}: Solange die Frage da steht, liegt Caesars Schild nicht auf dem Telefon`, { size, lang: "en" }, async (tab) => {
      assert.equal(await tab.evaluate(inPage("signCoversPhone()")), false);
    });
  }

  for (const size of [{ width: 360, height: 640 }, { width: 375, height: 553 }, { width: 720, height: 789 }]) {
    unanswered(`${size.width}×${size.height}: „Einstellungen“ steht neben „Datenschutz“ und nicht allein in einer Zeile`, { size, lang: "de" }, async (tab) => {
      assert.deepEqual(await tab.evaluate(inPage("settingsPlace()")), { besideLink: true });
    });
  }

  for (const size of [{ width: 1100, height: 800 }, { width: 1440, height: 900 }, { width: 1800, height: 1043 }]) {
    unanswered(`${size.width} px: Die Cookie-Frage steht am Rechner in einer Zeile, Datenschutz und Einstellungen stehen nebeneinander darunter`, { size, lang: "de" }, async (tab) => {
      assert.deepEqual(await tab.evaluate(inPage("questionOnDesktop()")), { linesOfQuestion: 1, linksSideBySide: true });
    });
  }

  for (const size of [PHONE, { width: 1440, height: 900 }]) {
    unanswered(`${size.width} px: Ablehnen ist so leicht wie Zustimmen, beide Knöpfe sehen gleich aus`, { size, lang: "en" }, async (tab) => {
      const [necessary, all] = await tab.evaluate(inPage(`looksOf(${JSON.stringify(ANSWERS)})`));
      const { width: necessaryWidth, ...necessaryLook } = necessary;
      const { width: allWidth, ...allLook } = all;
      assert.deepEqual(necessaryLook, allLook);
      assert.ok(necessaryWidth >= allWidth, `„Necessary only“ ist schmaler (${necessaryWidth} px) als „Accept all“ (${allWidth} px)`);
    });
  }

  describePages();

  test("Schließt man die Einstellungen mit Escape, ohne zu antworten, steht die Frage wieder da; nach der Antwort bleibt sie weg, auch beim nächsten Besuch", () =>
    inTab(PHONE, async (tab) => {
      await click(tab, "Settings");
      assert.equal(await tab.evaluate(SETTINGS_SHOWN), true, "„Settings“ öffnet die Einstellungen nicht");
      await tab.press("Escape");
      assert.deepEqual([await tab.evaluate(QUESTION_SHOWN), await tab.evaluate(SETTINGS_SHOWN)], [true, false]);
      await click(tab, "Necessary only");
      assert.equal(await tab.evaluate(QUESTION_SHOWN), false, "Nach der Antwort steht die Frage noch da");
      await tab.open(HOME);
      assert.equal(await tab.evaluate(QUESTION_SHOWN), false, "Beim nächsten Besuch fragt die Seite noch einmal");
    }));

  for (const path of [HOME, SUBPAGE]) {
    test(`${path}: Auf langsamer Leitung steht die Frage von Anfang an da, und die Seite springt nicht, wenn die Skripte ankommen`, async () => {
      const tab = await browser.openTab(PHONE);
      try {
        const scripts = tab.hold(PAGE_SCRIPTS);
        await tab.cdp("Page.navigate", { url: `${server.origin}${path}` });
        await tab.until("Die Cookie-Frage steht da, bevor die Skripte ankommen", QUESTION_SHOWN);
        const before = await tab.evaluate(`document.fonts.ready.then(() => ${inPage("placesOnPage()")})`);
        scripts.release();
        await tab.settle();
        assert.deepEqual(await tab.evaluate(inPage("placesOnPage()")), before);
      } finally {
        await tab.close();
      }
    });
  }

  for (const size of ALL_THREE) {
    test(`${size.width} px: Kleopatra spricht vor und nach der Antwort im selben Streifen, Caesar und Telefon bleiben fast gleich groß`, () =>
      inTab(size, async (tab) => {
        const before = await tab.evaluate(inPage("stage()"));
        await click(tab, "Necessary only");
        const afterwards = await tab.evaluate(inPage("stage()"));
        assert.deepEqual([before.voice, afterwards.voice], [true, true]);
        assert.ok(before.phoneHeight >= SMALLEST_SHARE_OF_PHONE * afterwards.phoneHeight, `Telefon mit Frage ${before.phoneHeight} px, danach ${afterwards.phoneHeight} px hoch`);
      }));

    test(`${size.width} px: „Cookie settings“ im Fuß klappt die Einstellungen im Fuß auf, ganz im Bild und ohne etwas zu verdecken`, () =>
      inTab(size, async (tab) => {
        await click(tab, "Necessary only");
        assert.ok(await tab.evaluate(clickByText("footer button", "Cookie settings")), "Im Fuß fehlt „Cookie settings“");
        await tab.settle();
        assert.deepEqual(await tab.evaluate(inPage("settingsInFooter()")), { inWindow: true, covered: [] });
      }));
  }
});
