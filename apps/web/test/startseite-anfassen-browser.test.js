import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { chooseLanguage, inPage, scrollToSection } from "./startseite-im-browser.js";

const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const DEVICES = Object.freeze({
  "Am Computer (1280×800)": { width: 1280, height: 800 },
  "Auf dem Handy (390×664)": { width: 390, height: 664, touch: true },
});
const WIDE_ENOUGH_FOR_TASKS = Object.freeze({
  "Am Computer (1280×800)": { width: 1280, height: 800 },
  "Im halb breiten Fenster (740×990)": { width: 740, height: 990 },
});
const BUST = Object.freeze({ en: "Bust of Julius Caesar. Tap him and he answers.", de: "Büste von Julius Caesar. Tipp ihn an, dann antwortet er." });
const FIRST_ANSWER = Object.freeze({ en: "Not now. Hermes will take it.", de: "Jetzt nicht. Hermes geht ran." });
const SECOND_ANSWER = "I crossed the Rubicon. I’m not crossing a phone menu.";

const CHOICES = Object.freeze([
  {
    what: "Fragt man Hermes beim Schutz nach der Adresse, steht im Bild die neue Frage mit neuer Antwort",
    section: "schutz",
    devices: DEVICES,
    button: { en: "Address", de: "Adresse" },
    before: "Caesar’s password?”",
    after: { en: ["does Caesar live?”", "“No idea."], de: ["Caesar eigentlich?“", "„Keine Ahnung."] },
  },
  {
    what: "Wählt man beim Ablauf den Mantel, zeigt das Bild diesen Auftrag mit Antwort und Ergebnis",
    section: "loslegen",
    devices: WIDE_ENOUGH_FOR_TASKS,
    button: { en: "Find the cloak", de: "Mantel suchen" },
    before: "Table for four, Friday, 8 pm.",
    after: { en: ["Did I leave my cloak there?", "It’s here.”"], de: ["Liegt mein Mantel noch dort?"] },
  },
]);

const labelled = (label) => `document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)})`;
const isReadable = (wording) => `[...document.querySelectorAll('[role="status"]')].some((element) => element.checkVisibility({ opacityProperty: true }) && element.textContent.trim() === ${JSON.stringify(wording)})`;
function shownInPicture(section) {
  return inPage(`inScope("svg text").map((element) => element.textContent).join(" ")`, { scope: `#${section}` });
}

async function waitForWords(tab, section, wordings) {
  await tab.until(`Im Bild von #${section} steht: ${wordings.join(" / ")}`, `((shown) => ${JSON.stringify(wordings)}.every((wording) => shown.includes(wording)))(${shownInPicture(section)})`);
}

function caesarTests(onEveryDevice) {
  onEveryDevice("Tippt man Caesar an, antwortet er, beim nächsten Mal mit einem anderen Satz, und „DE“ übersetzt ihn", async (tab) => {
    await tab.clickOn("Caesar", labelled(BUST.en));
    await tab.until("Caesar antwortet", isReadable(FIRST_ANSWER.en));
    await chooseLanguage(tab, "de");
    assert.ok(await tab.evaluate(isReadable(FIRST_ANSWER.de)), `Nach „DE“ sagt Caesar nicht „${FIRST_ANSWER.de}“`);
    await chooseLanguage(tab, "en");
    await tab.clickOn("Caesar", labelled(BUST.en));
    await tab.until("Caesar antwortet anders", isReadable(SECOND_ANSWER));
  });
}

function choiceTests(onEveryDevice) {
  for (const { what, section, devices, button, before: first, after: then } of CHOICES) {
    onEveryDevice(`${what}, auch nach „DE“`, async (tab) => {
      await scrollToSection(tab, section);
      await waitForWords(tab, section, [first]);
      assert.ok(await tab.evaluate(clickByText(`#${section} button`, button.en)), `Es fehlt der Knopf „${button.en}“`);
      await waitForWords(tab, section, then.en);
      assert.ok(!(await tab.evaluate(shownInPicture(section))).includes(first), `Im Bild steht noch „${first}“`);
      await chooseLanguage(tab, "de");
      await waitForWords(tab, section, then.de);
      const pressed = await tab.evaluate(`[...document.querySelectorAll("#${section} [aria-pressed=true]")].map((element) => element.textContent.trim())`);
      assert.deepEqual(pressed, [button.de], "Als gewählt gilt der falsche Knopf");
    }, devices);
  }
}

describe("Startseite zum Anfassen: Caesar und Auswahl", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-anfassen-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: "https://app.sundartha.com" } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  function onEveryDevice(what, check, devices = DEVICES) {
    for (const [device, size] of Object.entries(devices)) {
      test(`${device}: ${what}`, async () => {
        const tab = await browser.openTab(size);
        try {
          assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
          assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
          await tab.settle();
          await check(tab);
          assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
        } finally {
          await tab.close();
        }
      });
    }
  }

  caesarTests(onEveryDevice);
  choiceTests(onEveryDevice);
});
