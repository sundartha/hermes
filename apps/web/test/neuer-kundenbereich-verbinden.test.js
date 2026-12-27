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
const COPIED = "Kopiert";
const MCP_ADDRESS = "https://app.sundartha.com/mcp";
const CLAUDE_WITH_HERMES_FILLED_IN =
  "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Hermes&connectorUrl=https%3A%2F%2Fapp.sundartha.com%2Fmcp";
const CHATGPT_PLUGINS = "https://chatgpt.com/plugins#no_universal_links";
const OPEN_CHATGPT = "ChatGPT öffnen";
const OPEN_CHATGPT_EN = "Open ChatGPT";
const TO_FIND_IN_CHATGPT = ["Hinzufügen", "Benutzerdefinierten MCP-Server hinzufügen", "Hermes", "Server-URL"];
const NUMBER_OF_STEPS = 3;
const HTTP_OK = 200;
const READING_TIME_MS = 3000;

const CLAUDE = "Claude";
const CHATGPT = "ChatGPT";
const OTHER = "Andere KI";
const WAYS = [CLAUDE, CHATGPT, OTHER];
const WITH_WINDOW = [CHATGPT, OTHER];
const WAY_PATTERNS = Object.freeze({ [CLAUDE]: /^Claude\b/, [CHATGPT]: /^ChatGPT\b/, [OTHER]: /andere KI|(other|different) AI/i });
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

function inWindow(selector) {
  return [...document.querySelectorAll("dialog[open] *")].filter((element) => element.matches(selector) && isShown(element));
}

function promptElement(address) {
  const holdsIt = (element) => element.textContent.includes(address);
  return inWindow("*").find((element) => holdsIt(element) && oneLine(element.textContent) !== address && ![...element.children].some(holdsIt));
}

const FUNCTIONS = [wayIn, inWindow, promptElement].map(String).join("\n");
const inPage = (expression) => `(() => { ${IN_PAGE}; ${FUNCTIONS}; return ${expression}; })()`;
const way = (place, name) => inPage(`wayIn("${place}", ${WAY_PATTERNS[name]})`);
const wayIsShown = (place, name) => `Boolean(${way(place, name)})`;
const hasFocus = (element) => `Boolean(${element}) && ${element} === document.activeElement`;
const openChatgptLink = (label = OPEN_CHATGPT) => inPage(`inWindow("a[href], button").find((one) => oneLine(one.innerText) === ${JSON.stringify(label)})`);
const PROMPT_TEXT = inPage(`oneLine(promptElement(${JSON.stringify(MCP_ADDRESS)})?.textContent ?? "")`);
const COPY_PROMPT = inPage(`inWindow("button").find((button) => /kopieren|copy/i.test(button.innerText))`);
const WINDOW_TEXT = inPage(`(openSheet()?.texts ?? []).join(" ")`);
const WINDOW_READY = Object.freeze({
  [CHATGPT]: `Boolean(${openChatgptLink()} ?? ${openChatgptLink(OPEN_CHATGPT_EN)})`,
  [OTHER]: `Boolean(${PROMPT_TEXT} && ${COPY_PROMPT})`,
});
const windowMatches = (pattern) => `${pattern}.test(${WINDOW_TEXT})`;
const WINDOW_SAYS_DONE = inPage(`(openSheet()?.texts ?? []).includes(${JSON.stringify(COPIED)})`);
const ADDRESS_STANDS_ALONE = inPage(`inWindow("*").some((element) => oneLine(element.textContent) === ${JSON.stringify(MCP_ADDRESS)})`);
const MARKED = `String(getSelection()).replace(/\\s+/g, " ").trim()`;
const FOCUS_IS_VISIBLE_ON_PAGE = inPage(`Boolean(document.activeElement?.closest("main")) && isShown(document.activeElement)`);
const BROKEN_IMAGES = `[...document.images].filter((image) => image.checkVisibility() && image.complete && !image.naturalWidth).map((image) => image.src)`;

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

async function openWindow(tab, name, place) {
  await choose(tab, name, place);
  await tab.until(`Nach dem Klick auf „${name}“ ist das Fenster mit dem Weg dorthin offen`, WINDOW_READY[name]);
  await tab.settle();
}

async function assertChoiceOnlyIn(tab, place) {
  const elsewhere = place === "card" ? "left" : "card";
  for (const name of WAYS) {
    await seeWay(tab, place, name);
    assert.equal(await tab.evaluate(wayIsShown(elsewhere, name)), false, `„${name}“ steht zugleich ${PLACE_NAMES[elsewhere]}`);
  }
}

function placeTests() {
  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px, noch keine Anrufe: Links steht „${CONNECT_TITLE}“ mit Claude, ChatGPT, einer anderen KI und einem Beispielsatz, die Karte sagt nichts dazu`, async () => {
      await withAccount({ size, calls: NO_CALLS.calls }, async (tab) => {
        const seen = await lookWhen(tab, `„${CONNECT_TITLE}“ steht da`, textIsShown(CONNECT_TITLE));
        await assertChoiceOnlyIn(tab, "left");
        assert.ok(seen.texts.join(" ").includes(EXAMPLE), `Der Beispielsatz „${EXAMPLE}“ fehlt (gesehen: ${seen.texts.join(" | ")})`);
        assert.ok(!seen.card.includes(CONNECT_TITLE) && !/Assistent/.test(seen.card), `In der Karte steht auch etwas zum Assistenten: ${seen.card}`);
      });
    });

    test(`${size.width} px, mit Anrufen: Claude, ChatGPT und eine andere KI stehen in der Karte, links stehen nur die Anrufe`, async () => {
      await withAccount({ size, calls: WITH_CALLS.calls }, async (tab) => {
        await assertChoiceOnlyIn(tab, "card");
        const seen = await lookWhen(tab, "Der Anruf steht da", textIsShown(CALL.recipientName));
        for (const text of [CONNECT_TITLE, EXAMPLE]) assert.ok(!seen.texts.join(" ").includes(text), `„${text}“ steht noch neben den Anrufen`);
      });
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

async function assertStepsShown(tab) {
  const steps = await tab.evaluate(inPage(`inWindow("li").map((step) => shownTexts(step).join(" "))`));
  assert.equal(steps.length, NUMBER_OF_STEPS, `Das Fenster zeigt nicht ${NUMBER_OF_STEPS} Schritte, sondern: ${steps.join(" | ")}`);
  const missing = TO_FIND_IN_CHATGPT.filter((wording) => !steps.join(" ").includes(wording));
  assert.deepEqual(missing, [], `Diese Angaben für ChatGPT fehlen in den Schritten: ${steps.join(" | ")}`);
}

async function assertAddressToCopyByHand(tab) {
  await tab.until("Genau die Adresse ist markiert", `${MARKED} === ${JSON.stringify(MCP_ADDRESS)}`);
  assert.ok(await tab.evaluate(ADDRESS_STANDS_ALONE), `Die Adresse ${MCP_ADDRESS} steht nicht für sich im Fenster`);
  assert.doesNotMatch(await tab.evaluate(WINDOW_TEXT), SAYS_COPIED, "Das Fenster sagt „kopiert“, obwohl nichts kopiert wurde");
}

function chatgptTests() {
  for (const [browser, clipboard, { name, place, calls }] of [
    ["", CLIPBOARD_ALLOWED, NO_CALLS],
    ["", CLIPBOARD_ALLOWED, WITH_CALLS],
    [", auch in einem Browser ohne navigator.clipboard", CLIPBOARD_MISSING, NO_CALLS],
  ]) {
    test(`${name}: „ChatGPT“ kopiert die Adresse von Hermes und zeigt drei Schritte, erst „${OPEN_CHATGPT}“ öffnet ChatGPT in einem neuen Tab${browser}`, async () => {
      await withAccount({ calls, clipboard }, async (tab) => {
        await openWindow(tab, CHATGPT, place);
        await assertStepsShown(tab);
        await tab.until("Das Fenster sagt, dass die Adresse kopiert ist", windowMatches(SAYS_COPIED));
        assert.deepEqual(await copiedTexts(tab), [MCP_ADDRESS], "In der Zwischenablage liegt nicht genau die Adresse");
        assert.deepEqual(await openedTabs(tab), [], "Schon die Wahl von „ChatGPT“ öffnet etwas, bevor man die Schritte lesen kann");
        await tab.clickOn(`„${OPEN_CHATGPT}“`, openChatgptLink());
        assert.deepEqual(await openedTabs(tab), [{ url: CHATGPT_PLUGINS, newTab: true }]);
      });
    });
  }

  test("Wer aus ChatGPT zurückkommt, um weiterzulesen, findet die Schritte und den Hinweis auf die kopierte Adresse noch vor", async () => {
    await withAccount({}, async (tab) => {
      await openWindow(tab, CHATGPT);
      await tab.clickOn(`„${OPEN_CHATGPT}“`, openChatgptLink());
      await new Promise((resolve) => setTimeout(resolve, READING_TIME_MS));
      await assertStepsShown(tab);
      assert.match(await tab.evaluate(WINDOW_TEXT), SAYS_COPIED);
    });
  });

  test("Verweigert der Browser das Kopieren, ist die Adresse zu lesen und markiert, und nirgends steht, sie sei kopiert", async () => {
    await withAccount({ clipboard: CLIPBOARD_REFUSED }, async (tab) => {
      await openWindow(tab, CHATGPT);
      await assertStepsShown(tab);
      await assertAddressToCopyByHand(tab);
    });
  });

  test("Klappt das Kopieren erst und beim nächsten Mal nicht, behauptet das Fenster nicht mehr, die Adresse sei kopiert", async () => {
    await withAccount({}, async (tab) => {
      await openWindow(tab, CHATGPT);
      await tab.until("Das Fenster sagt, dass die Adresse kopiert ist", windowMatches(SAYS_COPIED));
      await tapClose(tab);
      await tab.until("Das Fenster ist zu", NO_SHEET);
      await tab.evaluate(`{ ${CLIPBOARD_REFUSED} } undefined`);
      await openWindow(tab, CHATGPT);
      await assertAddressToCopyByHand(tab);
    });
  });
}

function promptTests() {
  for (const { name, place, calls } of [NO_CALLS, WITH_CALLS]) {
    test(`${name}: Für eine andere KI steht der Auftrag mit der Adresse von Hermes da und lässt sich kopieren, danach steht „${COPIED}“ da`, async () => {
      await withAccount({ calls }, async (tab) => {
        await openWindow(tab, OTHER, place);
        const prompt = await tab.evaluate(PROMPT_TEXT);
        assert.match(prompt, /Richte .*Hermes/, "Im Auftrag steht nicht, dass die KI Hermes einrichten soll");
        await tab.clickOn("Der Knopf zum Kopieren des Auftrags", COPY_PROMPT);
        await tab.until(`„${COPIED}“ steht da`, WINDOW_SAYS_DONE);
        assert.deepEqual(await copiedTexts(tab), [prompt]);
      });
    });
  }

  test("Verweigert der Browser das Kopieren des Auftrags, ist er markiert, und das Fenster sagt das statt „Kopiert“", async () => {
    await withAccount({ clipboard: CLIPBOARD_REFUSED }, async (tab) => {
      await openWindow(tab, OTHER);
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
    for (const name of WITH_WINDOW) {
      test(`${situation}, „${name}“: Das Fenster schließt per Escape, Kreuz und Klick daneben. Danach steht der Fokus wieder auf „${name}“, und die Seite lässt sich scrollen`, async () => {
        await withAccount({ calls }, async (tab) => {
          for (const [closing, close] of WAYS_TO_CLOSE_WINDOW) {
            await openWindow(tab, name, place);
            await close(tab);
            await tab.until(`Das Fenster ist zu durch ${closing}`, NO_SHEET);
            assert.ok(await tab.evaluate(hasFocus(way(place, name))), `Nach ${closing} steht der Fokus nicht auf „${name}“`);
          }
          await assertPageScrolls(tab);
        });
      });
    }
  }

  test("Mit der Tastatur allein lassen sich die Schritte für ChatGPT öffnen und ChatGPT aufrufen", async () => {
    await withAccount({}, async (tab) => {
      await seeWay(tab, "left", CHATGPT);
      await tabUntil(tab, CHATGPT, hasFocus(way("left", CHATGPT)));
      await tab.press("Enter");
      await tab.until("Die Schritte sind offen", WINDOW_READY[CHATGPT]);
      await tabUntil(tab, OPEN_CHATGPT, hasFocus(openChatgptLink()));
      await tab.press("Enter");
      assert.deepEqual(await openedTabs(tab), [{ url: CHATGPT_PLUGINS, newTab: true }]);
    });
  });

  test("Vorleseprogramme sagen jedes Fenster mit seiner sichtbaren Überschrift an", async () => {
    await withAccount({}, async (tab) => {
      for (const name of WITH_WINDOW) {
        await openWindow(tab, name);
        const [heading] = await tab.evaluate(inPage(`inWindow("h1, h2, h3").map((one) => oneLine(one.textContent))`));
        const spoken = await tab.readAloud(`document.querySelector("dialog[open]")`);
        assert.ok(heading, `Das Fenster zu „${name}“ hat keine Überschrift`);
        assert.equal(spoken.find(({ role }) => role === "dialog")?.name, heading);
        await tapClose(tab);
        await tab.until("Das Fenster ist zu", NO_SHEET);
      }
    });
  });
}

function backgroundTests() {
  test("Trifft die Nummer ein, während der Kunde ChatGPT verbindet, bleiben die Schritte unverändert stehen", async () => {
    await withAccount({ numberStatus: "provisioning" }, async (tab) => {
      await openWindow(tab, CHATGPT);
      await tab.until("Das Fenster sagt, dass die Adresse kopiert ist", windowMatches(SAYS_COPIED));
      const steps = await tab.evaluate(WINDOW_TEXT);
      answerStateWith(account);
      await lookWhen(tab, "Die Nummer ist da", textIsShown(NUMBER_SHOWN));
      assert.equal(await tab.evaluate(WINDOW_TEXT), steps, "Im Fenster steht etwas anderes als vorher");
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    });
  });

  test("Trifft der erste Anruf ein, während die Schritte offen sind, bleiben sie offen. Nach dem Schließen steht der Fokus auf der Seite und nicht im Nichts", async () => {
    await withAccount({ calls: [] }, async (tab) => {
      await openWindow(tab, CHATGPT);
      answerStateWith(having({ calls: [CALL] }));
      await comeBackAfterAMinute(tab);
      await lookWhen(tab, "Hinter dem Fenster steht der erste Anruf", textIsShown(CALL.recipientName));
      await assertStepsShown(tab);
      await tapClose(tab);
      await tab.until("Das Fenster ist zu", NO_SHEET);
      assert.ok(await tab.evaluate(FOCUS_IS_VISIBLE_ON_PAGE), "Der Fokus ist verloren, Tastaturnutzer stehen wieder am Seitenanfang");
    });
  });

  for (const name of WITH_WINDOW) {
    test(`Läuft die Anmeldung ab, während das Fenster zu „${name}“ offen ist, geht es zu, der Weg zur Anmeldung ist frei, und die Wahl des Assistenten ist weg`, async () => {
      await withAccount({}, async (tab) => {
        await openWindow(tab, name);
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
}

const ALSO_THE_SAME = [MCP_ADDRESS, CALL.recipientName, CALL.goal];
const languageIs = (lang) => `document.documentElement.lang === "${lang}"`;

function viewTests() {
  for (const { name, place, calls, english, german } of [
    { ...NO_CALLS, english: textIsShown(CONNECT_TITLE_EN), german: textIsShown(CONNECT_TITLE) },
    { ...WITH_CALLS, english: textIsShown(CALL.recipientName), german: textIsShown(CALL.recipientName) },
  ]) {
    test(`${name}: DE schaltet jeden Text der Wahl und der beiden Fenster um`, async () => {
      await withAccount({ lang: "en", calls }, async (tab) => {
        const seen = { [name]: await lookWhen(tab, "Die englische Seite steht da", english) };
        for (const chosen of WITH_WINDOW) {
          await openWindow(tab, chosen, place);
          seen[chosen] = await lookWhen(tab, `Das englische Fenster zu „${chosen}“ steht da`, WINDOW_READY[chosen]);
          await tab.press("Escape");
          await tab.until("Das Fenster ist zu", NO_SHEET);
        }
        assert.ok(await tab.evaluate(clickLanguage("DE")), "Im Fuß ist kein Knopf „DE“ zu sehen");
        assertTranslated(await lookWhen(tab, "Die deutsche Seite steht da", `${languageIs("de")} && ${german}`), seen[name], ALSO_THE_SAME);
        for (const chosen of WITH_WINDOW) {
          await openWindow(tab, chosen, place);
          assertTranslated(await lookWhen(tab, `Das deutsche Fenster zu „${chosen}“ steht da`, WINDOW_READY[chosen]), seen[chosen], ALSO_THE_SAME);
          await tab.press("Escape");
          await tab.until("Das Fenster ist zu", NO_SHEET);
        }
        assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy des Gateways");
        assert.deepEqual(tab.foreign, [], "Die Seite fragt einen fremden Ursprung an");
        assert.deepEqual(await tab.evaluate(BROKEN_IMAGES), [], "Diese Bilder fehlen");
      });
    });
  }
}

describe("Neuer Kundenbereich /app: Assistent verbinden", { skip: SKIP }, () => {
  before(() => startAccountSite("neuer-kundenbereich-verbinden-"));
  after(stopAccountSite);

  placeTests();
  claudeTests();
  chatgptTests();
  promptTests();
  windowTests();
  backgroundTests();
  viewTests();
});
