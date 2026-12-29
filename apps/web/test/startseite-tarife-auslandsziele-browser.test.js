import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, isShown, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";

const HOME = "/";
const OVERVIEW_PAGE = "/minutenverbrauch";
const HTTP_OK = 200;
const HALF = 2;
const PLANS = "#preise";
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 664, touch: true });
const DESKTOP = Object.freeze({ width: 1280, height: 800 });

const GERMAN = {
  browserLanguage: "de-DE",
  sentence: "Manche Auslandsziele verbrauchen mehrere Minuten je Gesprächsminute.",
  necessaryOnly: "Nur notwendige",
};
const ENGLISH = {
  browserLanguage: "en-US",
  sentence: "Some international destinations use several minutes per minute of talk time.",
  necessaryOnly: "Necessary only",
};

function timesShown(plans, sentence) {
  return shownText(document.querySelector(plans)).split(sentence).length - 1;
}

function linkSaying(plans, sentence) {
  return [...document.querySelectorAll(`${plans} a`)].find((link) => isShown(link) && shownText(link) === sentence);
}

function middleOfFirstLine(plans, sentence) {
  const link = linkSaying(plans, sentence);
  link.scrollIntoView({ block: "center", behavior: "instant" });
  const [line] = link.getClientRects();
  return { left: line.left + line.width / HALF, top: line.top + line.height / HALF };
}

const inPlans = (look, sentence) => `(() => {
  const HALF = ${HALF};
  ${[isShown, shownText, linkSaying].map(String).join("\n")}
  return (${look})(${JSON.stringify(PLANS)}, ${JSON.stringify(sentence)});
})()`;

describe("Tarife auf der Startseite: Auslandsziele, die mehr Minuten verbrauchen", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-auslandsziele-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: "https://app.sundartha.com" } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  for (const { where, size, words } of [
    { where: "Desktop, Deutsch", size: DESKTOP, words: GERMAN },
    { where: "Desktop, Englisch", size: DESKTOP, words: ENGLISH },
    { where: "Handy, Deutsch", size: PHONE, words: GERMAN },
    { where: "Handy, Englisch", size: PHONE, words: ENGLISH },
  ]) {
    test(`${where}: Bei den Tarifen steht einmal „${words.sentence}“, ein Klick darauf öffnet die Übersicht je Land`, async () => {
      const tab = await browser.openTab({ ...size, browserLanguage: words.browserLanguage });
      try {
        assert.equal(await tab.open(HOME), HTTP_OK);
        assert.ok(await tab.evaluate(clickByText('[role="dialog"] button', words.necessaryOnly)), `Im Cookie-Hinweis fehlt „${words.necessaryOnly}“`);
        await tab.settle();

        assert.equal(await tab.evaluate(inPlans(timesShown, words.sentence)), 1, `So oft ist bei den Tarifen zu sehen: „${words.sentence}“`);
        assert.ok(await tab.evaluate(`Boolean(${inPlans(linkSaying, words.sentence)})`), "Der Satz ist bei den Tarifen kein Verweis");
        const { left, top } = await tab.evaluate(inPlans(middleOfFirstLine, words.sentence));
        await tab.clickAt(left, top);
        await tab.until(`Der Klick öffnet ${OVERVIEW_PAGE}`, `location.pathname === ${JSON.stringify(OVERVIEW_PAGE)}`);
      } finally {
        await tab.close();
      }
    });
  }
});
