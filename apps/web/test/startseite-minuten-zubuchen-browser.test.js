import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";
import { assertReadable, inPage, inScope } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PLANS = "#preise";
const ROUNDING_PX = 2;
const COMPUTER = Object.freeze({ width: 1440, height: 900 });
const HALF_WINDOW = Object.freeze({ width: 740, height: 990 });
const PHONES = [
  { width: 360, height: 640 },
  { width: 375, height: 667 },
  { width: 390, height: 844 },
];
const LOW_UPRIGHT_WINDOW = Object.freeze({ width: 600, height: 620 });
const SIZES = [...PHONES, LOW_UPRIGHT_WINDOW, HALF_WINDOW, { width: 900, height: 1043 }, { width: 1366, height: 600 }, COMPUTER];
const WHEN_MINUTES_RUN_OUT = {
  "en-US": "Out of minutes? Hermes pauses until your next billing month. You only pay extra if you add minutes yourself.",
  "de-DE": "Minuten aufgebraucht? Hermes pausiert bis zum nächsten Abrechnungsmonat. Extra kostet es nur, wenn du Minuten dazubuchst.",
};
const ONE_SENTENCE_PER_LINE = 2;

function whenMinutesRunOut() {
  const note = inScope(".tarif-aufgebraucht")[0];
  const range = document.createRange();
  range.selectNodeContents(note);
  const lineTops = new Set([...range.getClientRects()].map(({ top }) => Math.round(top)));
  const section = document.querySelector("#preise").getBoundingClientRect();
  return { text: shownText(note), lines: lineTops.size, sectionHeight: section.height, windowHeight: innerHeight };
}

const ask = (tab, call) => tab.evaluate(inPage(call, { scope: PLANS, functions: [whenMinutesRunOut] }));

describe("Startseite: was passiert, wenn die Minuten aufgebraucht sind", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    const env = { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP };
    site = buildSite("startseite-minuten-zubuchen-", "dist", { env });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onPlans(options, visit) {
    const tab = await browser.openTab({ ...COMPUTER, reducedMotion: true, ...options });
    try {
      assert.equal(await tab.open(HOME), HTTP_OK, "Die gebaute Website hat keine Startseite");
      const necessary = options.browserLanguage === "de-DE" ? "Nur notwendige" : "Necessary only";
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", necessary)), `Die Cookie-Frage hat keinen Knopf „${necessary}“`);
      await tab.settle();
      await tab.evaluate(`document.querySelector(${JSON.stringify(PLANS)}).scrollIntoView({ block: "start", behavior: "instant" })`);
      await tab.settle();
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  for (const browserLanguage of ["en-US", "de-DE"]) {
    test(`${browserLanguage}: Unter den Tarifen steht, dass Hermes ohne Minuten pausiert und extra nur kostet, was man selbst dazubucht`, () =>
      onPlans({ browserLanguage }, async (tab) => {
        const { text } = await ask(tab, "whenMinutesRunOut()");
        assert.equal(text, WHEN_MINUTES_RUN_OUT[browserLanguage]);
      }));

    test(`Halbes Fenster, ${browserLanguage}: Jeder der beiden Sätze dazu steht in einer eigenen Zeile`, () =>
      onPlans({ ...HALF_WINDOW, browserLanguage }, async (tab) => {
        const { lines } = await ask(tab, "whenMinutesRunOut()");
        assert.equal(lines, ONE_SENTENCE_PER_LINE, `Erwartet sind ${ONE_SENTENCE_PER_LINE} Zeilen, der Hinweis steht in ${lines}`);
      }));

    for (const size of SIZES) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Alle Texte der Tarife sind vollständig lesbar`, () =>
        onPlans({ ...size, browserLanguage }, async (tab) => assertReadable(await tab.evaluate(inPage("whatIsShown()", { scope: PLANS })), "Tarife")));

      test(`${size.width}×${size.height}, ${browserLanguage}: Die Tarife passen samt diesem Hinweis ganz ins Fenster`, () =>
        onPlans({ ...size, browserLanguage }, async (tab) => {
          const { sectionHeight, windowHeight } = await ask(tab, "whenMinutesRunOut()");
          assert.ok(sectionHeight <= windowHeight + ROUNDING_PX, `Die Tarife sind ${Math.round(sectionHeight)} px hoch, das Fenster ${windowHeight} px`);
        }));
    }
  }
});
