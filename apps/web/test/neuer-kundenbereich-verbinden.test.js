import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { CLIPBOARD_ALLOWED, CLIPBOARD_MISSING, CLIPBOARD_REFUSED } from "./neue-seite-im-browser.js";
import { NO_SHEET, WAYS_TO_CLOSE_WINDOW, assertPageScrolls, tabUntil, tapClose } from "./neuer-kundenbereich-blatt.js";
import {
  CALL, CONNECT_TITLE, CONNECT_TITLE_EN, DESKTOP, IN_PAGE, LOGIN_TARGET, NUMBER_SHOWN, PAGE, PHONE, SKIP, TAB_AND_CLOCK, account,
  answerStateWith, assertTranslated, clickLanguage, comeBackAfterAMinute, isShown, linkIsShown, lookWhen, oneLine, signedOut, startAccountSite,
  stopAccountSite, textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const EXAMPLE = "Ruf beim Friseur an und verschieb meinen Termin.";
const MCP_ADDRESS = "https://app.sundartha.com/mcp";
const CLAUDE_WITH_HERMES_FILLED_IN =
  "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Hermes&connectorUrl=https%3A%2F%2Fapp.sundartha.com%2Fmcp";
const HTTP_OK = 200;

const CLAUDE = "Claude";
const OTHER = "Andere KI";
const WAY_PATTERNS = Object.freeze({ [CLAUDE]: /^Claude$/, [OTHER]: /^(Andere KI|Another AI)$/ });
const CHOICE = Object.freeze({ de: ["Claude", "Andere KI"], en: ["Claude", "Another AI"] });
const CHOICE_TITLES = Object.freeze({
  de: { left: CONNECT_TITLE, card: "Assistent verbinden" },
  en: { left: CONNECT_TITLE_EN, card: "Connect your assistant" },
});
const PROMPT_WORDS = Object.freeze({
  de: { prompt: /^Richte .*Hermes/, copy: "Auftrag kopieren", copied: "Kopiert" },
  en: { prompt: /^Please set up Hermes/, copy: "Copy prompt", copied: "Copied" },
});
const SAYS_COPIED = /(?<!\bnicht )\bkopiert\b|liegt[^.]*Zwischenablage/i;
const SAYS_MARKED = /markiert/i;

const NO_CALLS = Object.freeze({ name: "Ohne Anrufe", place: "left", calls: [] });
const WITH_CALLS = Object.freeze({ name: "Mit Anrufen", place: "card", calls: [CALL] });
const PLACE_NAMES = Object.freeze({ left: "links", card: "in der Karte" });

const RECORD_TABS_INSTEAD_OF_OPENING = `window.__geoeffnet = [];
window.open = (url, target) => { window.__geoeffnet.push({ url: String(url), newTab: target !== "_self" }); return null; };
addEventListener("click", (event) => {
  const link = event.target.closest?.("a[href]");
  if (!link || event.defaultPrevented) return;
  event.preventDefault();
  window.__geoeffnet.push({ url: link.href, newTab: link.target === "_blank" });
});`;

function wayIn(place, pattern) {
  const inPlace = (element) => !element.closest("dialog") && Boolean(element.closest("aside")) === (place === "card");
  return [...document.querySelectorAll("main a[href], main button")].find((one) => isShown(one) && inPlace(one) && pattern.test(oneLine(one.innerText)));
}

function shownWays(root) {
  const copiesTheSentenceBesideIt = (one) => Boolean(one.parentElement.querySelector(":scope > q"));
  const ways = [...root.querySelectorAll("a[href], button")].filter((one) => isShown(one) && !copiesTheSentenceBesideIt(one));
  return ways.map((one) => oneLine(one.innerText));
}

function choiceUnder(title) {
  const headings = [...document.querySelectorAll("main h2")].filter(isShown);
  const heading = headings.find((one) => oneLine(one.innerText) === title);
  return heading ? shownWays(heading.closest("section")) : [];
}

function namesOfAi() {
  return shownWays(document).filter((name) => /\b(Claude|ChatGPT|KI|AI)\b/.test(name));
}

function inWindow(selector) {
  return [...document.querySelectorAll("dialog[open] *")].filter((element) => element.matches(selector) && isShown(element));
}

function promptElement(address) {
  const holdsIt = (element) => element.textContent.includes(address);
  return inWindow("*").find((element) => holdsIt(element) && oneLine(element.textContent) !== address && ![...element.children].some(holdsIt));
}

const FUNCTIONS = [wayIn, shownWays, choiceUnder, namesOfAi, inWindow, promptElement].map(String).join("\n");
const inPage = (expression) => `(() => { ${IN_PAGE}; ${FUNCTIONS}; return ${expression}; })()`;
const way = (place, name) => inPage(`wayIn("${place}", ${WAY_PATTERNS[name]})`);
const wayIsShown = (place, name) => `Boolean(${way(place, name)})`;
const hasFocus = (element) => `Boolean(${element}) && ${element} === document.activeElement`;
const PROMPT_TEXT = inPage(`oneLine(promptElement(${JSON.stringify(MCP_ADDRESS)})?.textContent ?? "")`);
const COPY_PROMPT = inPage(`inWindow("button").find((button) => /^(Auftrag kopieren|Copy prompt)$/.test(oneLine(button.innerText)))`);
const WINDOW_TEXT = inPage(`(openSheet()?.texts ?? []).join(" ")`);
const WINDOW_READY = `Boolean(${PROMPT_TEXT} && ${COPY_PROMPT})`;
const windowMatches = (pattern) => `${pattern}.test(${WINDOW_TEXT})`;
const windowShows = (text) => inPage(`(openSheet()?.texts ?? []).includes(${JSON.stringify(text)})`);
const MARKED = `String(getSelection()).replace(/\\s+/g, " ").trim()`;
const FOCUS_IS_VISIBLE_ON_PAGE = inPage(`Boolean(document.activeElement?.closest("main")) && isShown(document.activeElement)`);
const BROKEN_IMAGES = `[...document.images].filter((image) => image.checkVisibility() && image.complete && !image.naturalWidth).map((image) => image.src)`;

const languageIs = (lang) => `document.documentElement.lang === "${lang}"`;

const openedTabs = (tab) => tab.evaluate("window.__geoeffnet");
const copiedTexts = (tab) => tab.evaluate("window.__kopiert");
const having = (options) => ({ language } = {}) => account({ language, ...options });

async function withAccount({ size, lang, address = PAGE, clipboard = CLIPBOARD_ALLOWED, ...options }, check) {
  await withTab({ size, lang, reply: having(options), beforeScripts: [TAB_AND_CLOCK, RECORD_TABS_INSTEAD_OF_OPENING, clipboard] }, async (tab) => {
    assert.equal(await tab.open(address), HTTP_OK);
    await check(tab);
  });
}

async function seeWay(tab, place, name) {
  await tab.until(`„${name}“ steht ${PLACE_NAMES[place]} zur Wahl`, wayIsShown(place, name));
}

async function choose(tab, name, place = NO_CALLS.place) {
  await seeWay(tab, place, name);
  await tab.clickOn(`„${name}“`, way(place, name));
}

async function openWindow(tab, place) {
  await choose(tab, OTHER, place);
  await tab.until(`Nach dem Klick auf „${OTHER}“ ist das Fenster mit dem Auftrag offen`, WINDOW_READY);
  await tab.settle();
}

async function assertChoiceOnlyIn(tab, place, lang = "de") {
  await tab.until(`Die Seite steht auf „${lang}“ da`, languageIs(lang));
  await seeWay(tab, place, CLAUDE);
  await tab.settle();
  const { left, card } = CHOICE_TITLES[lang];
  const seen = await tab.evaluate(inPage(`({ left: choiceUnder(${JSON.stringify(left)}), card: choiceUnder(${JSON.stringify(card)}), everywhere: namesOfAi() })`));
  assert.deepEqual(seen, { left: [], card: [], [place]: CHOICE[lang], everywhere: CHOICE[lang] }, `Zur Wahl steht nicht genau ${CHOICE[lang].join(" und ")}, nur ${PLACE_NAMES[place]}`);
}

function placeTests() {
  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px, noch keine Anrufe: Links steht „${CONNECT_TITLE}“ mit genau „Claude“ und „Andere KI“ und einem Beispielsatz, die Karte sagt nichts dazu`, async () => {
      await withAccount({ size, calls: NO_CALLS.calls }, async (tab) => {
        const seen = await lookWhen(tab, `„${CONNECT_TITLE}“ steht da`, textIsShown(CONNECT_TITLE));
        await assertChoiceOnlyIn(tab, "left");
        assert.ok(seen.texts.join(" ").includes(EXAMPLE), `Der Beispielsatz „${EXAMPLE}“ fehlt (gesehen: ${seen.texts.join(" | ")})`);
        assert.ok(!seen.card.includes(CONNECT_TITLE) && !/Assistent/.test(seen.card), `In der Karte steht auch etwas zum Assistenten: ${seen.card}`);
      });
    });

    test(`${size.width} px, mit Anrufen: Genau „Claude“ und „Andere KI“ stehen in der Karte, links stehen nur die Anrufe`, async () => {
      await withAccount({ size, calls: WITH_CALLS.calls }, async (tab) => {
        await assertChoiceOnlyIn(tab, "card");
        const seen = await lookWhen(tab, "Der Anruf steht da", textIsShown(CALL.recipientName));
        for (const text of [CONNECT_TITLE, EXAMPLE]) assert.ok(!seen.texts.join(" ").includes(text), `„${text}“ steht noch neben den Anrufen`);
      });
    });
  }

  for (const { name, place, calls } of [NO_CALLS, WITH_CALLS]) {
    test(`${name}, auf Englisch: Zur Wahl stehen ${PLACE_NAMES[place]} genau „Claude“ und „Another AI“`, async () => {
      await withAccount({ lang: "en", calls }, (tab) => assertChoiceOnlyIn(tab, place, "en"));
    });
  }

  test("Direkt nach dem Kauf, solange die Nummer noch eingerichtet wird, steht die Wahl des Assistenten schon da", async () => {
    await withAccount({ numberStatus: "provisioning" }, (tab) => assertChoiceOnlyIn(tab, "left"));
  });

  test("Trifft der erste Anruf ein, steht er ohne Neuladen links, und die Wahl des Assistenten rückt in die Karte", async () => {
    await withAccount({ calls: [] }, async (tab) => {
      await seeWay(tab, "left", CLAUDE);
      answerStateWith(having({ calls: [CALL] }));
      await comeBackAfterAMinute(tab);
      const seen = await lookWhen(tab, "Der erste Anruf steht da", textIsShown(CALL.recipientName));
      await assertChoiceOnlyIn(tab, "card");
      assert.ok(!seen.texts.join(" ").includes(CONNECT_TITLE), `„${CONNECT_TITLE}“ steht noch da`);
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    });
  });

  test(`Der Verweis ${PAGE}#verbinden zeigt die Wahl des Assistenten, ohne ein Fenster darüberzulegen`, async () => {
    await withAccount({ address: `${PAGE}#verbinden` }, async (tab) => {
      await assertChoiceOnlyIn(tab, "left");
      await tab.settle();
      assert.ok(await tab.evaluate(NO_SHEET), "Ungefragt liegt ein Fenster über der Seite");
    });
  });
}

function claudeTests() {
  for (const { name, place, calls } of [NO_CALLS, WITH_CALLS]) {
    test(`${name}: „Claude“ öffnet Claude mit eingetragenem Hermes in einem neuen Tab, ohne ein Fenster dazwischen`, async () => {
      await withAccount({ calls }, async (tab) => {
        await choose(tab, CLAUDE, place);
        assert.deepEqual(await openedTabs(tab), [{ url: CLAUDE_WITH_HERMES_FILLED_IN, newTab: true }]);
        assert.ok(await tab.evaluate(NO_SHEET), "Auf der Seite geht zusätzlich ein Fenster auf");
      });
    });
  }
}

function promptTests() {
  for (const { name, place, calls, lang, browser = "", clipboard } of [
    { ...NO_CALLS, lang: "de" },
    { ...WITH_CALLS, lang: "de" },
    { ...NO_CALLS, lang: "en" },
    { ...WITH_CALLS, lang: "en" },
    { ...NO_CALLS, lang: "de", browser: ", auch in einem Browser ohne navigator.clipboard", clipboard: CLIPBOARD_MISSING },
  ]) {
    const { prompt: wording, copy, copied } = PROMPT_WORDS[lang];
    test(`${name}: Für eine andere KI steht der Auftrag mit der Adresse von Hermes da, „${copy}“ kopiert ihn, danach steht „${copied}“ da (${lang}${browser})`, async () => {
      await withAccount({ lang, calls, clipboard }, async (tab) => {
        await tab.until(`Die Seite steht auf „${lang}“ da`, languageIs(lang));
        await openWindow(tab, place);
        const prompt = await tab.evaluate(PROMPT_TEXT);
        assert.match(prompt, wording, "Im Auftrag steht nicht, dass die KI Hermes einrichten soll");
        assert.ok(await tab.evaluate(windowShows(copy)), `Der Knopf heißt nicht „${copy}“`);
        await tab.clickOn(`„${copy}“`, COPY_PROMPT);
        await tab.until(`„${copied}“ steht da`, windowShows(copied));
        assert.deepEqual(await copiedTexts(tab), [prompt]);
      });
    });
  }

  test("Verweigert der Browser das Kopieren des Auftrags, ist er markiert, und das Fenster sagt das statt „Kopiert“", async () => {
    await withAccount({ clipboard: CLIPBOARD_REFUSED }, async (tab) => {
      await openWindow(tab);
      const prompt = await tab.evaluate(PROMPT_TEXT);
      await tab.clickOn("Der Knopf zum Kopieren des Auftrags", COPY_PROMPT);
      await tab.until("Das Fenster sagt, dass der Auftrag markiert ist", windowMatches(SAYS_MARKED));
      assert.doesNotMatch(await tab.evaluate(WINDOW_TEXT), SAYS_COPIED, "Das Fenster sagt „kopiert“, obwohl nichts kopiert wurde");
      assert.equal(await tab.evaluate(MARKED), prompt, "Der Auftrag ist nicht markiert");
    });
  });
}

function windowTests() {
  for (const { name: situation, place, calls } of [NO_CALLS, WITH_CALLS]) {
    test(`${situation}: Das Fenster zu „${OTHER}“ schließt per Escape, Kreuz und Klick daneben. Danach steht der Fokus wieder auf „${OTHER}“`, async () => {
      await withAccount({ calls }, async (tab) => {
        for (const [closing, close] of WAYS_TO_CLOSE_WINDOW) {
          await openWindow(tab, place);
          await close(tab);
          await tab.until(`Das Fenster ist zu durch ${closing}`, NO_SHEET);
          assert.ok(await tab.evaluate(hasFocus(way(place, OTHER))), `Nach ${closing} steht der Fokus nicht auf „${OTHER}“`);
        }
      });
    });
  }

  test(`390 px: Ist das Fenster zu „${OTHER}“ wieder zu, lässt sich die Seite scrollen`, async () => {
    await withAccount({ size: PHONE, calls: WITH_CALLS.calls }, async (tab) => {
      await openWindow(tab, WITH_CALLS.place);
      await tab.press("Escape");
      await tab.until("Das Fenster ist zu", NO_SHEET);
      await assertPageScrolls(tab);
    });
  });

  test(`Mit der Tastatur allein lässt sich „${OTHER}“ öffnen und der Auftrag kopieren`, async () => {
    await withAccount({}, async (tab) => {
      await seeWay(tab, "left", OTHER);
      await tabUntil(tab, OTHER, hasFocus(way("left", OTHER)));
      await tab.press("Enter");
      await tab.until("Das Fenster mit dem Auftrag ist offen", WINDOW_READY);
      const prompt = await tab.evaluate(PROMPT_TEXT);
      await tabUntil(tab, PROMPT_WORDS.de.copy, hasFocus(COPY_PROMPT));
      await tab.press("Enter");
      await tab.until(`„${PROMPT_WORDS.de.copied}“ steht da`, windowShows(PROMPT_WORDS.de.copied));
      assert.deepEqual(await copiedTexts(tab), [prompt]);
    });
  });

  test("Vorleseprogramme sagen das Fenster mit seiner sichtbaren Überschrift an", async () => {
    await withAccount({}, async (tab) => {
      await openWindow(tab);
      const [heading] = await tab.evaluate(inPage(`inWindow("h1, h2, h3").map((one) => oneLine(one.textContent))`));
      const spoken = await tab.readAloud(`document.querySelector("dialog[open]")`);
      assert.ok(heading, `Das Fenster zu „${OTHER}“ hat keine Überschrift`);
      assert.equal(spoken.find(({ role }) => role === "dialog")?.name, heading);
    });
  });
}

function backgroundTests() {
  test("Trifft die Nummer ein, während der Kunde eine andere KI verbindet, bleibt das Fenster unverändert stehen", async () => {
    await withAccount({ numberStatus: "provisioning" }, async (tab) => {
      await openWindow(tab);
      const before = await tab.evaluate(WINDOW_TEXT);
      answerStateWith(account);
      await lookWhen(tab, "Die Nummer ist da", textIsShown(NUMBER_SHOWN));
      assert.equal(await tab.evaluate(WINDOW_TEXT), before, "Im Fenster steht etwas anderes als vorher");
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    });
  });

  test("Trifft der erste Anruf ein, während das Fenster mit dem Auftrag offen ist, bleibt es offen. Nach dem Schließen steht der Fokus auf der Seite und nicht im Nichts", async () => {
    await withAccount({ calls: [] }, async (tab) => {
      await openWindow(tab);
      const before = await tab.evaluate(WINDOW_TEXT);
      answerStateWith(having({ calls: [CALL] }));
      await comeBackAfterAMinute(tab);
      await lookWhen(tab, "Hinter dem Fenster steht der erste Anruf", textIsShown(CALL.recipientName));
      assert.equal(await tab.evaluate(WINDOW_TEXT), before, "Das Fenster mit dem Auftrag steht nicht mehr unverändert da");
      await tapClose(tab);
      await tab.until("Das Fenster ist zu", NO_SHEET);
      assert.ok(await tab.evaluate(FOCUS_IS_VISIBLE_ON_PAGE), "Der Fokus ist verloren, Tastaturnutzer stehen wieder am Seitenanfang");
    });
  });

  test(`Läuft die Anmeldung ab, während das Fenster zu „${OTHER}“ offen ist, geht es zu, der Weg zur Anmeldung ist frei, und die Wahl des Assistenten ist weg`, async () => {
    await withAccount({}, async (tab) => {
      await openWindow(tab);
      answerStateWith(signedOut);
      await comeBackAfterAMinute(tab);
      await lookWhen(tab, "Der Weg zur Anmeldung steht da", linkIsShown(LOGIN_TARGET));
      await tab.until("Über der Anmeldung liegt kein Fenster", NO_SHEET);
      for (const place of Object.keys(PLACE_NAMES)) {
        assert.equal(await tab.evaluate(wayIsShown(place, CLAUDE)), false, `Ohne Anmeldung steht „${CLAUDE}“ noch ${PLACE_NAMES[place]}`);
      }
    });
  });
}

const ALSO_THE_SAME = [MCP_ADDRESS, CALL.recipientName, CALL.goal];

async function assertSafeAndComplete(tab) {
  assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy des Gateways");
  assert.deepEqual(tab.foreign, [], "Die Seite fragt einen fremden Ursprung an");
  assert.deepEqual(await tab.evaluate(BROKEN_IMAGES), [], "Diese Bilder fehlen");
}

function viewTests() {
  for (const { name, place, calls, english, german } of [
    { ...NO_CALLS, english: textIsShown(CONNECT_TITLE_EN), german: textIsShown(CONNECT_TITLE) },
    { ...WITH_CALLS, english: textIsShown(CALL.recipientName), german: textIsShown(CALL.recipientName) },
  ]) {
    test(`${name}: DE schaltet jeden Text der Wahl und des Fensters um, und die Seite hält die Sicherheitsregeln des Gateways ein, fragt nichts Fremdes an und zeigt alle Bilder`, async () => {
      await withAccount({ lang: "en", calls }, async (tab) => {
        const englishPage = await lookWhen(tab, "Die englische Seite steht da", english);
        await openWindow(tab, place);
        const englishWindow = await lookWhen(tab, "Das englische Fenster steht da", WINDOW_READY);
        await tab.press("Escape");
        await tab.until("Das Fenster ist zu", NO_SHEET);
        assert.ok(await tab.evaluate(clickLanguage("DE")), "Im Fuß ist kein Knopf „DE“ zu sehen");
        assertTranslated(await lookWhen(tab, "Die deutsche Seite steht da", `${languageIs("de")} && ${german}`), englishPage, ALSO_THE_SAME);
        await openWindow(tab, place);
        assertTranslated(await lookWhen(tab, "Das deutsche Fenster steht da", WINDOW_READY), englishWindow, ALSO_THE_SAME);
        await assertSafeAndComplete(tab);
      });
    });
  }
}

describe("Neuer Kundenbereich /app: Assistent verbinden", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  placeTests();
  claudeTests();
  promptTests();
  windowTests();
  backgroundTests();
  viewTests();
});
