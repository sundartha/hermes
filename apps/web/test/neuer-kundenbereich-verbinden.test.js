import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { CLIPBOARD_ALLOWED, CLIPBOARD_MISSING, CLIPBOARD_REFUSED } from "./neue-seite-im-browser.js";
import {
  NO_SHEET, ROUNDING, SHEET, WAYS_TO_CLOSE_SHEET, assertAtBottom, assertPageScrolls, assertSheetUsable, assertTouchable, tabUntil, tapClose, tapInto,
} from "./neuer-kundenbereich-blatt.js";
import {
  DESKTOP, IN_PAGE, LOGIN_TARGET, NUMBER_SHOWN, PAGE, PHONE, SKIP, SMALL_PHONE, TAB_AND_CLOCK, account, answerStateWith, assertTranslated, boxOf,
  clickLanguage, comeBackAfterAMinute, isShown, linkIsShown, lookWhen, oneLine, serverError, signedOut, startAccountSite, stopAccountSite, textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const CONNECT = "Assistenten verbinden";
const CONNECT_EN = "Connect your assistant";
const TITLE = "Welchen Assistenten nutzt du?";
const TITLE_EN = "Which assistant do you use?";
const TRY_AGAIN = "Noch einmal versuchen";
const ASK_YOUR_ASSISTANT = "Wer hat heute angerufen?";
const COPIED = "Kopiert";
const MCP_ADDRESS = "https://app.sundartha.com/mcp";
const CLAUDE_CONNECT_URL =
  "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Hermes&connectorUrl=https%3A%2F%2Fapp.sundartha.com%2Fmcp";
const CHATGPT_PLUGINS_URL = "https://chatgpt.com/plugins#no_universal_links";
const DIRECT_LINK = `${PAGE}#verbinden`;
const HTTP_OK = 200;
const HALF = 0.5;
const INSIDE_EDGE = 8;
const READING_TIME_MS = 3000;

const CHATGPT = "ChatGPT";
const CLAUDE = "Claude";
const OTHER = "Eine andere KI";
const BY_PROMPT = ["Gemini", "Muse", OTHER];
const ASSISTANTS = [CHATGPT, CLAUDE, ...BY_PROMPT];
const OPTION_PATTERNS = Object.freeze({ [CHATGPT]: /^ChatGPT/, [CLAUDE]: /^Claude/, Gemini: /^Gemini/, Muse: /^Muse/, [OTHER]: /andere|another|other/i });
const SAME_IN_BOTH_LANGUAGES = [CHATGPT, CLAUDE, "Gemini", "Muse", MCP_ADDRESS];
const ONE_CLICK = /\bein(em)? klick/i;

const SAYS_ADDRESS_IS_COPIED = /Adresse[^.:]*\b(ist|wurde|liegt)(?![^.:]*nicht)[^.:]*(kopiert|Zwischenablage)/i;
const SAYS_ADDRESS_IS_MARKED = /Adresse[^.:]*markiert/i;
const SAYS_PROMPT_IS_MARKED = /markiert/i;

const RECORD_OPENED_TABS = `window.__geoeffnet = [];
window.open = (url) => { window.__geoeffnet.push({ url: String(url), newTab: true }); return null; };
addEventListener("click", (event) => {
  const link = event.target.closest?.("a[href]");
  if (!link || event.defaultPrevented) return;
  event.preventDefault();
  window.__geoeffnet.push({ url: link.href, newTab: link.target === "_blank" });
});`;

function dialogElements(selector) {
  return [...(document.querySelector("dialog[open]")?.querySelectorAll(selector) ?? [])].filter(isShown);
}

function optionFor(pattern) {
  return dialogElements("button").find((button) => pattern.test(oneLine(button.innerText)));
}

function promptElement(address) {
  const holdsIt = (element) => element.textContent.includes(address);
  return dialogElements("*").find((element) => holdsIt(element) && oneLine(element.textContent) !== address && ![...element.children].some(holdsIt));
}

function addressElement(address) {
  return dialogElements("*").findLast((element) => oneLine(element.textContent) === address);
}

function copyButtonBeside(element) {
  const buttonIn = (holder) => [...holder.querySelectorAll("button")].find((button) => isShown(button) && /kopieren/i.test(button.innerText));
  let holder = element;
  while (holder && !buttonIn(holder)) holder = holder.parentElement;
  return holder && buttonIn(holder);
}

function spotOf(element) {
  if (!element) return null;
  element.scrollIntoView({ block: "center", behavior: "instant" });
  return boxOf(element);
}

function pokingOut() {
  const { left, right } = document.querySelector("dialog[open]").getBoundingClientRect();
  return dialogElements("*").filter((element) => {
    const box = element.getBoundingClientRect();
    return box.left < left - 1 || box.right > right + 1;
  }).map((element) => oneLine(element.textContent) || element.tagName);
}

const FUNCTIONS = [dialogElements, optionFor, promptElement, addressElement, copyButtonBeside, spotOf, pokingOut].map(String).join("\n");
const inPage = (expression) => `(() => { ${IN_PAGE}; ${FUNCTIONS}; return ${expression}; })()`;
const option = (name) => `optionFor(${OPTION_PATTERNS[name]})`;
const PROMPT = `promptElement(${JSON.stringify(MCP_ADDRESS)})`;
const ADDRESS = `addressElement(${JSON.stringify(MCP_ADDRESS)})`;
const DIALOG_TEXT = `(openSheet()?.texts ?? []).join(" ")`;
const dialogSays = (pattern) => inPage(`${pattern}.test(${DIALOG_TEXT})`);
const CONNECT_BUTTON = `shownButton(${JSON.stringify(CONNECT)}, { exact: false })`;
const CONNECT_SHOWN = inPage(`Boolean(${CONNECT_BUTTON})`);
const CHOICE_OPEN = inPage(`${DIALOG_TEXT}.includes(${JSON.stringify(TITLE)})`);
const CHOICE_OPEN_EN = inPage(`${DIALOG_TEXT}.includes(${JSON.stringify(TITLE_EN)})`);
const MARKED = `String(getSelection()).replace(/\\s+/g, " ").trim()`;

const openedTabs = (tab) => tab.evaluate("window.__geoeffnet");
const copiedTexts = (tab) => tab.evaluate("window.__kopiert");
const dialogText = (tab) => tab.evaluate(inPage(DIALOG_TEXT));

async function withAccount({ size, lang, hash = "", beforeScripts = [], reply, ...options }, check) {
  const answer = reply ?? (({ language } = {}) => account({ language, ...options }));
  await withTab({ size, lang, reply: answer, beforeScripts: [TAB_AND_CLOCK, RECORD_OPENED_TABS, ...beforeScripts] }, async (tab) => {
    assert.equal(await tab.open(`${PAGE}${hash}`), HTTP_OK);
    await check(tab);
  });
}

async function tapOn(tab, what, element) {
  const spot = await tab.evaluate(inPage(`spotOf(${element})`));
  assert.ok(spot, `${what} ist nicht zu sehen`);
  await tapInto(tab, spot);
}

async function openChoice(tab) {
  await tab.until(`Der Knopf „${CONNECT}“ steht da`, CONNECT_SHOWN);
  await tapOn(tab, `Der Knopf „${CONNECT}“`, CONNECT_BUTTON);
  return lookWhen(tab, `Die Auswahl „${TITLE}“ ist offen`, CHOICE_OPEN);
}

async function choose(tab, name) {
  await tapOn(tab, `„${name}“ in der Auswahl`, option(name));
  await tab.until(`Bei „${name}“ steht die Adresse von Hermes`, inPage(`Boolean(${ADDRESS})`));
  await tab.settle();
}

async function openChoiceWith(tab, name) {
  await openChoice(tab);
  await choose(tab, name);
}

const linkTo = (url) => `dialogElements("a[href]").find((link) => link.href === ${JSON.stringify(url)})`;

function openingTests() {
  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: „${CONNECT}“ öffnet die Auswahl mit ChatGPT, Claude, Gemini, Muse und „Eine andere KI“`, async () => {
      await withAccount({ size }, async (tab) => {
        await tab.until("Die Nummer steht da", textIsShown(NUMBER_SHOWN));
        assert.ok(await tab.evaluate(NO_SHEET), "Die Auswahl geht ungefragt auf");
        await openChoice(tab);
        for (const name of ASSISTANTS) assert.ok(await tab.evaluate(inPage(`Boolean(${option(name)})`)), `„${name}“ fehlt in der Auswahl`);
        const sheet = await tab.evaluate(SHEET);
        if (size === PHONE) {
          await assertAtBottom(tab, "Die Auswahl ist am Handy kein Blatt von unten");
          return;
        }
        assert.ok(sheet.bottom < size.height - ROUNDING && sheet.top > 0, "Die Auswahl klebt am Desktop am Rand, statt als Fenster zu stehen");
        assert.ok(sheet.left > 0 && sheet.right < size.width, "Neben der Auswahl ist am Desktop kein Platz zum Klicken");
      });
    });

    test(`${size.width} px: Der Verweis ${DIRECT_LINK} öffnet die Auswahl von selbst, auch wenn die Nummer noch eingerichtet wird`, async () => {
      for (const numberStatus of ["active", "provisioning"]) {
        await withAccount({ size, hash: "#verbinden", numberStatus }, (tab) => tab.until(`Die Auswahl ist offen (Nummer: ${numberStatus})`, CHOICE_OPEN));
      }
    });
  }

  test(`Ohne Anmeldung öffnet ${DIRECT_LINK} keine Auswahl, sondern bittet um die Anmeldung`, async () => {
    await withAccount({ hash: "#verbinden", reply: signedOut }, async (tab) => {
      await lookWhen(tab, "Der Weg zur Anmeldung steht da", linkIsShown(LOGIN_TARGET));
      assert.ok(await tab.evaluate(NO_SHEET), "Über der Anmeldung liegt die Auswahl");
      assert.equal(await tab.evaluate(CONNECT_SHOWN), false, `„${CONNECT}“ steht ohne Anmeldung da`);
    });
  });

  test(`Lädt der Bereich bei ${DIRECT_LINK} erst im zweiten Versuch, geht die Auswahl dann auf`, async () => {
    await withAccount({ hash: "#verbinden", reply: serverError }, async (tab) => {
      await lookWhen(tab, `„${TRY_AGAIN}“ steht da`, textIsShown(TRY_AGAIN));
      assert.ok(await tab.evaluate(NO_SHEET), "Über der Fehlermeldung liegt die Auswahl");
      answerStateWith(account);
      await tapOn(tab, `„${TRY_AGAIN}“`, `shownButton(${JSON.stringify(TRY_AGAIN)})`);
      await tab.until("Die Auswahl ist offen", CHOICE_OPEN);
    });
  });
}

function backgroundTests() {
  test("Wer die von selbst geöffnete Auswahl schließt, bekommt sie nicht noch einmal, wenn die Nummer eintrifft, die Seite neu nachsieht oder die Sprache wechselt", async () => {
    await withAccount({ size: PHONE, hash: "#verbinden", numberStatus: "provisioning" }, async (tab) => {
      await tab.until("Die Auswahl ist offen", CHOICE_OPEN);
      await tapClose(tab);
      await tab.until("Die Auswahl ist zu", NO_SHEET);
      answerStateWith(account);
      await lookWhen(tab, "Die Nummer ist da", textIsShown(NUMBER_SHOWN));
      assert.ok(await tab.evaluate(NO_SHEET), "Die Auswahl geht wieder auf, sobald die Nummer eintrifft");
      answerStateWith(() => account({ accountEmail: "neu@example.com" }));
      await comeBackAfterAMinute(tab);
      await lookWhen(tab, "Die Seite hat neu nachgesehen", textIsShown("neu@example.com"));
      assert.ok(await tab.evaluate(NO_SHEET), "Die Auswahl geht bei der Rückkehr in den Tab wieder auf");
      assert.ok(await tab.evaluate(clickLanguage("EN")), "Im Fuß ist kein Knopf „EN“ zu sehen");
      await lookWhen(tab, "Die englische Fassung steht", textIsShown(CONNECT_EN));
      assert.ok(await tab.evaluate(NO_SHEET), "Die Auswahl geht beim Sprachwechsel wieder auf");
    });
  });

  test("Trifft die Nummer ein, während der Kunde verbindet, bleiben Auswahl und gewählter Assistent stehen", async () => {
    await withAccount({ numberStatus: "provisioning" }, async (tab) => {
      await openChoiceWith(tab, "Gemini");
      const chosen = await dialogText(tab);
      answerStateWith(account);
      await lookWhen(tab, "Die Nummer ist da", textIsShown(NUMBER_SHOWN));
      assert.equal(await dialogText(tab), chosen, "In der Auswahl steht etwas anderes als vorher");
      assert.equal(tab.loads(), 1, "Die Seite wurde neu geladen");
    });
  });

  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Läuft die Anmeldung ab, geht die Auswahl zu, und der Weg zur Anmeldung ist frei`, async () => {
      await withAccount({ size }, async (tab) => {
        await openChoice(tab);
        answerStateWith(signedOut);
        await comeBackAfterAMinute(tab);
        await lookWhen(tab, "Der Weg zur Anmeldung steht da", linkIsShown(LOGIN_TARGET));
        await tab.until("Über der Anmeldung liegt keine Auswahl", NO_SHEET);
        assert.equal(await tab.evaluate(CONNECT_SHOWN), false, `„${CONNECT}“ steht ohne Anmeldung da`);
      });
    });
  }
}

function oneClickTests() {
  test("Claude: Der Knopf öffnet Claude mit vorausgefülltem Hermes in einem neuen Tab", async () => {
    await withAccount({}, async (tab) => {
      await openChoiceWith(tab, CLAUDE);
      await tapOn(tab, "Der Knopf zum Öffnen von Claude", linkTo(CLAUDE_CONNECT_URL));
      assert.deepEqual(await openedTabs(tab), [{ url: CLAUDE_CONNECT_URL, newTab: true }]);
    });
  });

  test("„Ein Klick“ steht nur bei Claude, denn ChatGPT braucht die eingefügte Adresse und alle anderen den Auftrag", async () => {
    await withAccount({}, async (tab) => {
      await openChoice(tab);
      assert.match(await tab.evaluate(inPage(`oneLine(${option(CLAUDE)}.innerText)`)), ONE_CLICK);
      for (const name of [CHATGPT, ...BY_PROMPT]) {
        await choose(tab, name);
        const { texts } = await tab.evaluate(SHEET);
        assert.equal(texts.filter((text) => ONE_CLICK.test(text)).length, 1, `Bei „${name}“ ist auch außerhalb von Claude von einem Klick die Rede: ${texts.join(" | ")}`);
      }
    });
  });

  for (const [name, clipboard] of [["", CLIPBOARD_ALLOWED], [", auch in einem Browser ohne navigator.clipboard", CLIPBOARD_MISSING]]) {
    test(`ChatGPT: Der Knopf kopiert die Adresse, öffnet ChatGPT in einem neuen Tab, und die Seite sagt, dass man sie dort einfügt${name}`, async () => {
      await withAccount({ beforeScripts: [clipboard] }, async (tab) => {
        await openChoiceWith(tab, CHATGPT);
        assert.doesNotMatch(await dialogText(tab), SAYS_ADDRESS_IS_COPIED, "Die Seite sagt schon vor dem Klick, die Adresse sei kopiert");
        await tapOn(tab, "Der Knopf zum Öffnen von ChatGPT", linkTo(CHATGPT_PLUGINS_URL));
        await lookWhen(tab, "Die Seite sagt, dass die Adresse kopiert ist", dialogSays(SAYS_ADDRESS_IS_COPIED));
        assert.match(await dialogText(tab), /füg/i, "Die Seite sagt nicht, dass man die Adresse in ChatGPT einfügt");
        assert.deepEqual(await copiedTexts(tab), [MCP_ADDRESS]);
        assert.deepEqual(await openedTabs(tab), [{ url: CHATGPT_PLUGINS_URL, newTab: true }]);
      });
    });
  }

  test("ChatGPT: Nach der Rückkehr aus dem neuen Tab steht noch da, dass die Adresse kopiert ist", async () => {
    await withAccount({ beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
      await openChoiceWith(tab, CHATGPT);
      await tapOn(tab, "Der Knopf zum Öffnen von ChatGPT", linkTo(CHATGPT_PLUGINS_URL));
      await tab.until("Die Seite sagt, dass die Adresse kopiert ist", dialogSays(SAYS_ADDRESS_IS_COPIED));
      await new Promise((resolve) => setTimeout(resolve, READING_TIME_MS));
      assert.match(await dialogText(tab), SAYS_ADDRESS_IS_COPIED);
    });
  });

  test("ChatGPT: Verweigert der Browser das Kopieren, ist die Adresse markiert, und die Seite sagt das statt „kopiert“", async () => {
    await withAccount({ beforeScripts: [CLIPBOARD_REFUSED] }, async (tab) => {
      await openChoiceWith(tab, CHATGPT);
      await tapOn(tab, "Der Knopf zum Öffnen von ChatGPT", linkTo(CHATGPT_PLUGINS_URL));
      await lookWhen(tab, "Die Seite sagt, dass die Adresse markiert ist", dialogSays(SAYS_ADDRESS_IS_MARKED));
      assert.doesNotMatch(await dialogText(tab), SAYS_ADDRESS_IS_COPIED);
      assert.equal(await tab.evaluate(MARKED), MCP_ADDRESS, "Die Adresse ist nicht markiert");
      assert.deepEqual(await openedTabs(tab), [{ url: CHATGPT_PLUGINS_URL, newTab: true }]);
    });
  });
}

function promptTests() {
  for (const name of BY_PROMPT) {
    test(`${name}: Der Auftrag mit der Adresse von Hermes lässt sich kopieren, danach steht „Kopiert“ da`, async () => {
      await withAccount({ beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
        await openChoiceWith(tab, name);
        const prompt = await tab.evaluate(inPage(`oneLine(${PROMPT}?.textContent ?? "")`));
        assert.ok(prompt.includes("Hermes"), `Der Auftrag fehlt (gesehen: ${await dialogText(tab)})`);
        await tapOn(tab, "Der Knopf zum Kopieren des Auftrags", `copyButtonBeside(${PROMPT})`);
        await tab.until(`„${COPIED}“ steht da`, inPage(`openSheet().texts.includes(${JSON.stringify(COPIED)})`));
        assert.deepEqual(await copiedTexts(tab), [prompt]);
      });
    });
  }

  test("Verweigert der Browser das Kopieren des Auftrags, ist er markiert, und die Seite sagt das statt „Kopiert“", async () => {
    await withAccount({ beforeScripts: [CLIPBOARD_REFUSED] }, async (tab) => {
      await openChoiceWith(tab, "Gemini");
      const prompt = await tab.evaluate(inPage(`oneLine(${PROMPT}?.textContent ?? "")`));
      await tapOn(tab, "Der Knopf zum Kopieren des Auftrags", `copyButtonBeside(${PROMPT})`);
      await lookWhen(tab, "Die Seite sagt, dass der Auftrag markiert ist", dialogSays(SAYS_PROMPT_IS_MARKED));
      assert.ok(!(await dialogText(tab)).includes(COPIED), "Die Seite sagt „Kopiert“, obwohl nichts kopiert wurde");
      assert.equal(await tab.evaluate(MARKED), prompt, "Der Auftrag ist nicht markiert");
    });
  });

  for (const size of [PHONE, DESKTOP]) {
    for (const name of ASSISTANTS) {
      test(`${size.width} px, ${name}: Adresse zum Kopieren und ein Satz zum Ausprobieren stehen da`, async () => {
        await withAccount({ size, beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
          await openChoiceWith(tab, name);
          assert.ok((await dialogText(tab)).includes(ASK_YOUR_ASSISTANT), `Der Satz „${ASK_YOUR_ASSISTANT}“ fehlt`);
          await tapOn(tab, "Der Knopf zum Kopieren der Adresse", `copyButtonBeside(${ADDRESS})`);
          await tab.until(`„${COPIED}“ steht da`, inPage(`openSheet().texts.includes(${JSON.stringify(COPIED)})`));
          assert.deepEqual(await copiedTexts(tab), [MCP_ADDRESS]);
        });
      });
    }
  }
}

const clickBeside = async (tab) => {
  const { left } = await tab.evaluate(SHEET);
  await tab.clickAt(HALF * left, HALF * DESKTOP.height);
};
const CLOSINGS = [
  ...WAYS_TO_CLOSE_SHEET.map(([way, close]) => ({ size: PHONE, way, close })),
  { size: DESKTOP, way: "Escape", close: (tab) => tab.press("Escape") },
  { size: DESKTOP, way: "das Kreuz", close: tapClose },
  { size: DESKTOP, way: "einen Klick daneben", close: clickBeside },
];
const CONNECT_FOCUSED = inPage(`${CONNECT_BUTTON} === document.activeElement`);
const focusIn = (element) => inPage(`Boolean(${element}) && ${element} === document.activeElement`);

function handlingTests() {
  for (const { size, way, close } of CLOSINGS) {
    test(`${size.width} px: Die Auswahl schließt durch ${way}. Danach steht der Fokus auf „${CONNECT}“, und die Seite lässt sich scrollen`, async () => {
      await withAccount({ size }, async (tab) => {
        await openChoice(tab);
        await close(tab);
        await tab.until("Die Auswahl ist zu", NO_SHEET);
        assert.ok(await tab.evaluate(CONNECT_FOCUSED), `Der Fokus steht nicht auf „${CONNECT}“`);
        await assertPageScrolls(tab);
      });
    });
  }

  test("1280 px: Ein Klick auf eine freie Stelle in der Auswahl schließt sie nicht", async () => {
    await withAccount({}, async (tab) => {
      await openChoice(tab);
      const { left, top } = await tab.evaluate(SHEET);
      await tab.clickAt(left + INSIDE_EDGE, top + INSIDE_EDGE);
      assert.ok(await tab.evaluate(CHOICE_OPEN), "Die Auswahl ist zu");
    });
  });

  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Mit der Tastatur allein lässt sich die Auswahl öffnen, ein Assistent wählen und der Auftrag kopieren`, async () => {
      await withAccount({ size, beforeScripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
        await tab.until(`„${CONNECT}“ steht da`, CONNECT_SHOWN);
        await tabUntil(tab, CONNECT, CONNECT_FOCUSED);
        await tab.press("Enter");
        await lookWhen(tab, "Die Auswahl ist offen", CHOICE_OPEN);
        await tabUntil(tab, "Muse", focusIn(option("Muse")));
        await tab.press("Enter");
        await tabUntil(tab, "Auftrag kopieren", focusIn(`copyButtonBeside(${PROMPT})`));
        await tab.press("Enter");
        await tab.until("Der Auftrag ist kopiert", "window.__kopiert.length === 1");
        assert.ok((await copiedTexts(tab))[0].includes(MCP_ADDRESS));
      });
    });
  }

  test("Bei abgeschalteten Bewegungen öffnet und schließt die Auswahl ohne Animation", async () => {
    await withAccount({ size: PHONE }, async (tab) => {
      await tab.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      await openChoice(tab);
      await tab.press("Escape");
      await tab.until("Die Auswahl ist zu", NO_SHEET);
      assert.deepEqual(await tab.motions(), [], "Hier bewegt sich etwas");
    });
  });

  test("Vorleseprogramme sagen das Fenster mit seiner Überschrift an", async () => {
    await withAccount({}, async (tab) => {
      await openChoice(tab);
      const spoken = await tab.readAloud(`document.querySelector("dialog[open]")`);
      assert.equal(spoken.find(({ role }) => role === "dialog")?.name, TITLE);
    });
  });
}

function viewTests() {
  for (const name of ASSISTANTS) {
    test(`${name}: DE schaltet jeden Text der Auswahl um, auch den schon gewählten Weg`, async () => {
      await withAccount({ lang: "en" }, async (tab) => {
        const connectInEnglish = `shownButton(${JSON.stringify(CONNECT_EN)}, { exact: false })`;
        await tab.until(`Der Knopf „${CONNECT_EN}“ steht da`, inPage(`Boolean(${connectInEnglish})`));
        await tapOn(tab, `Der Knopf „${CONNECT_EN}“`, connectInEnglish);
        await tab.until("Die Auswahl ist auf Englisch offen", CHOICE_OPEN_EN);
        await choose(tab, name);
        const english = await lookWhen(tab, "Die englische Fassung steht", CHOICE_OPEN_EN);
        await tab.press("Escape");
        await tab.until("Die Auswahl ist zu", NO_SHEET);
        assert.ok(await tab.evaluate(clickLanguage("DE")), "Im Fuß ist kein Knopf „DE“ zu sehen");
        assertTranslated(await openChoice(tab), english, SAME_IN_BOTH_LANGUAGES);
        await choose(tab, name);
        assertTranslated(await lookWhen(tab, "Die deutsche Fassung steht", CHOICE_OPEN), english, SAME_IN_BOTH_LANGUAGES);
      });
    });
  }

  for (const size of [SMALL_PHONE, PHONE, DESKTOP]) {
    test(`${size.width} px: Bei jeder Wahl ragt nichts heraus, das Kreuz bleibt zu sehen, und am Handy ist alles groß genug zum Tippen`, async () => {
      await withAccount({ size }, async (tab) => {
        const page = await lookWhen(tab, `„${CONNECT}“ steht da`, CONNECT_SHOWN);
        assert.ok(page.scrollWidth <= size.width, `waagrechter Überlauf: ${page.scrollWidth} px bei ${size.width} px Breite`);
        await openChoice(tab);
        for (const name of ASSISTANTS) {
          await choose(tab, name);
          assert.deepEqual(await tab.evaluate(inPage("pokingOut()")), [], `${name}: Das ragt seitlich aus der Auswahl`);
          await tab.evaluate(inPage(`spotOf(${ADDRESS})`));
          if (size !== DESKTOP) {
            await assertSheetUsable(tab, size);
            assertTouchable(await tab.evaluate(inPage(`dialogElements("a[href]").map((link) => ({ text: oneLine(link.innerText), ...boxOf(link) }))`)), size);
          }
        }
        assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy des Gateways");
        assert.deepEqual(tab.foreign, [], "Die Seite fragt einen fremden Ursprung an");
        const broken = await tab.evaluate(inPage(`dialogElements("img").filter((image) => image.complete && !image.naturalWidth).map((image) => image.src)`));
        assert.deepEqual(broken, [], "Diese Logos fehlen");
      });
    });
  }
}

describe("Neuer Kundenbereich /app: Assistent verbinden", { skip: SKIP }, () => {
  before(() => startAccountSite("neuer-kundenbereich-verbinden-"));
  after(stopAccountSite);

  openingTests();
  backgroundTests();
  oneClickTests();
  promptTests();
  handlingTests();
  viewTests();
});
