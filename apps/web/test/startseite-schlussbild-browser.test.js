import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { goToScene, SENATE, STORY_CLOCK, TAVERN } from "./anrufkarte-im-browser.js";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { chooseLanguage, inPage, sceneStops } from "./startseite-im-browser.js";

const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const SIZES = [{ width: 740, height: 990 }, { width: 600, height: 844 }, { width: 820, height: 1180 }];
const SMALLEST_PHONE = Object.freeze({ width: 320, height: 454 });
const NARROWEST_SENTENCE_PERCENT = 75;
const LARGEST_GAP_PERCENT = 10;
const TALKS = Object.freeze({ "In der Taverne": { scene: TAVERN, lastSentence: "For Caesar: yes." }, "Im Senat": { scene: SENATE, lastSentence: "I’ll let the cook know." } });

function closingPicture() {
  const HUNDRED = 100;
  const boxOf = (selector) => document.querySelector(`[data-geschichte] ${selector}`).getBoundingClientRect();
  const [sentence, list, caesar, cleopatra] = [".fa-schluss", ".zt", '[data-teil="ort-garten"] [data-teil="figur-caesar"]', '[data-teil="figur-kleopatra"]'].map(boxOf);
  const percentOfHeight = (px) => Math.round((HUNDRED * px) / innerHeight);
  return {
    sentenceWidth: Math.round((HUNDRED * sentence.width) / innerWidth),
    sentenceToList: percentOfHeight(list.top - sentence.bottom),
    listToGuests: percentOfHeight(Math.min(caesar.top, cleopatra.top) - list.bottom),
    isInWindow: sentence.left >= 0 && sentence.right <= innerWidth && list.left >= 0 && list.right <= innerWidth,
  };
}

function watchList() {
  const FULLY_SHOWN = 0.95;
  const boxOf = (element) => element.getBoundingClientRect();
  const list = document.querySelector("[data-geschichte] .zt");
  const shown = () => [...document.querySelectorAll("[data-geschichte] [data-blase]")].filter((bubble) => isShown(bubble) && Number(getComputedStyle(bubble).opacity) >= FULLY_SHOWN);
  const isUnderList = (bubble) => {
    const [above, below] = [boxOf(list), boxOf(bubble)];
    return above.left < below.right && above.right > below.left && above.top < below.bottom && above.bottom > below.top;
  };
  window.seenSentences = new Set();
  window.coveredSentences = new Set();
  const look = () => {
    for (const bubble of shown()) {
      const sentence = bubble.innerText.replace(/\s+/gu, " ");
      window.seenSentences.add(sentence);
      if (isShown(list) && isUnderList(bubble)) window.coveredSentences.add(sentence);
    }
    requestAnimationFrame(look);
  };
  look();
}

describe("Startseite: Zettel und Schlussbild der Geschichte im halb breiten Browserfenster", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-schlussbild-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: "https://app.sundartha.com" } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  for (const size of SIZES) {
    test(`${size.width}×${size.height}: Der Schlusssatz füllt die Breite, der Zettel hängt frei zwischen ihm und den Köpfen von Caesar und Kleopatra, in beiden Sprachen`, async () => {
      const tab = await browser.openTab(size);
      try {
        assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
        assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
        for (const lang of ["en", "de"]) {
          await chooseLanguage(tab, lang);
          await tab.evaluate(inPage(`scrollTo({ top: sceneStops().at(-1), behavior: "instant" })`, { functions: [sceneStops] }));
          await tab.until("Der Schlusssatz steht da", `(${isShown})(document.querySelector("[data-geschichte] .fa-schluss"))`);
          await tab.settle();
          const { sentenceWidth, sentenceToList, listToGuests, isInWindow } = await tab.evaluate(inPage("closingPicture()", { functions: [closingPicture] }));
          assert.ok(isInWindow, `${lang}: Satz oder Zettel ragt aus dem Fenster`);
          assert.ok(sentenceWidth >= NARROWEST_SENTENCE_PERCENT, `${lang}: Der Schlusssatz nimmt nur ${sentenceWidth} % der Breite ein`);
          assert.ok(sentenceToList >= 0 && sentenceToList <= LARGEST_GAP_PERCENT, `${lang}: Zwischen Satz und Zettel liegen ${sentenceToList} % der Höhe`);
          assert.ok(listToGuests >= 0, `${lang}: Der Zettel reicht ${-listToGuests} % der Höhe über die Köpfe`);
        }
        assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
      } finally {
        await tab.close();
      }
    });
  }

  for (const size of [...SIZES, SMALLEST_PHONE]) {
    test(`${size.width}×${size.height}: Der Zettel mit den Aufgaben verdeckt in Taverne und Senat keinen Satz des Gesprächs`, async (context) => {
      const tab = await browser.openTab({ ...size, beforeScripts: [STORY_CLOCK] });
      context.after(() => tab.close());
      assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
      await tab.evaluate(inPage("watchList()", { functions: [isShown, watchList] }));
      for (const [place, { scene, lastSentence }] of Object.entries(TALKS)) {
        await goToScene(tab, scene);
        await tab.until(`${place} ist der letzte Satz zu sehen`, `[...window.seenSentences].some((sentence) => sentence.includes("${lastSentence}"))`);
      }
      assert.deepEqual(await tab.evaluate("[...window.coveredSentences]"), [], "Diese Sätze lagen unter dem Zettel");
    });
  }
});
