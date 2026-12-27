import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { chooseLanguage, inPage, sceneStops } from "./startseite-im-browser.js";

const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const SIZES = [{ width: 740, height: 990 }, { width: 600, height: 844 }, { width: 820, height: 1180 }];
const NARROWEST_SENTENCE_PERCENT = 75;
const LARGEST_GAP_PERCENT = 10;

function closingPicture() {
  const HUNDRED = 100;
  const boxOf = (selector) => document.querySelector(`[data-geschichte] ${selector}`).getBoundingClientRect();
  const [sentence, list, lights] = [".fa-schluss", ".zt", ".f-kette"].map(boxOf);
  const percentOfHeight = (px) => Math.round((HUNDRED * px) / innerHeight);
  return {
    sentenceWidth: Math.round((HUNDRED * sentence.width) / innerWidth),
    sentenceToList: percentOfHeight(list.top - sentence.bottom),
    listToLights: percentOfHeight(lights.top - list.bottom),
    isInWindow: sentence.left >= 0 && sentence.right <= innerWidth && list.left >= 0 && list.right <= innerWidth,
  };
}

describe("Startseite: Schlussbild der Geschichte im halb breiten Browserfenster", { skip: SKIP }, () => {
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
    test(`${size.width}×${size.height}: Der Schlusssatz füllt die Breite, Zettel und Lichterkette folgen dicht darunter, ohne sich zu überdecken, in beiden Sprachen`, async () => {
      const tab = await browser.openTab(size);
      try {
        assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
        assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
        for (const lang of ["en", "de"]) {
          await chooseLanguage(tab, lang);
          await tab.evaluate(inPage(`scrollTo({ top: sceneStops().at(-1), behavior: "instant" })`, { functions: [sceneStops] }));
          await tab.until("Der Schlusssatz steht da", `(${isShown})(document.querySelector("[data-geschichte] .fa-schluss"))`);
          await tab.settle();
          const { sentenceWidth, sentenceToList, listToLights, isInWindow } = await tab.evaluate(inPage("closingPicture()", { functions: [closingPicture] }));
          assert.ok(isInWindow, `${lang}: Satz oder Zettel ragt aus dem Fenster`);
          assert.ok(sentenceWidth >= NARROWEST_SENTENCE_PERCENT, `${lang}: Der Schlusssatz nimmt nur ${sentenceWidth} % der Breite ein`);
          assert.ok(sentenceToList >= 0 && sentenceToList <= LARGEST_GAP_PERCENT, `${lang}: Zwischen Satz und Zettel liegen ${sentenceToList} % der Höhe`);
          assert.ok(listToLights >= 0 && listToLights <= LARGEST_GAP_PERCENT, `${lang}: Zwischen Zettel und Lichterkette liegen ${listToLights} % der Höhe`);
        }
        assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
      } finally {
        await tab.close();
      }
    });
  }
});
