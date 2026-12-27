import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, isShown, serveSite, shownText, startBrowser } from "./neue-seite-im-browser.js";

const APP = "https://app.sundartha.com";
const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1440, height: 900 });
const PHONES = [
  { width: 360, height: 640 }, { width: 360, height: 740 }, { width: 360, height: 800 }, { width: 375, height: 667 }, { width: 375, height: 812 },
  { width: 390, height: 664 }, { width: 390, height: 762 }, { width: 390, height: 844 }, { width: 430, height: 932 },
];
const LANGUAGES = ["en-US", "de-DE"];
const ROUNDING_PX = 2;
const SECTIONS = Object.freeze({ Ablauf: "loslegen", Schutz: "schutz", Tarife: "preise", Fragen: "fragen" });

function planTexts() {
  return [...document.querySelectorAll("#preise article")].map((card) => [...card.querySelectorAll("h3, p, li, a")].filter(isShown).map(shownText));
}

function planPlaces() {
  document.getElementById("preise").scrollIntoView({ block: "start", behavior: "instant" });
  return [...document.querySelectorAll("#preise article")].map((card) => {
    const { left, top, right, bottom } = card.getBoundingClientRect();
    return { left, top: Math.round(top), right, bottom: Math.round(bottom), inWindow: left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight };
  });
}

function tallerThanWindow(sections, tolerance) {
  return Object.keys(sections).filter((name) => document.getElementById(sections[name]).getBoundingClientRect().height > innerHeight + tolerance);
}

const inPage = (call) => `(() => { ${[isShown, shownText, planTexts, planPlaces, tallerThanWindow].map(String).join("\n")} return ${call}; })()`;

describe("Startseite am Handy: nichts ist angeschnitten", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-handy-ganz-im-bild-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onHome(options, visit) {
    const tab = await browser.openTab({ ...options, reducedMotion: true });
    try {
      assert.equal(await tab.open(HOME), HTTP_OK, "Die gebaute Website hat keine Startseite");
      const necessary = options.browserLanguage === "de-DE" ? "Nur notwendige" : "Necessary only";
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", necessary)), `Die Cookie-Frage hat keinen Knopf „${necessary}“`);
      await tab.settle();
      return await visit(tab);
    } finally {
      await tab.close();
    }
  }

  for (const size of PHONES) {
    for (const browserLanguage of LANGUAGES) {
      test(`${size.width}×${size.height}, ${browserLanguage}: Starter und Pro stehen nebeneinander und sind beide ganz zu sehen`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          const [starter, pro] = await tab.evaluate(inPage("planPlaces()"));
          assert.deepEqual([starter.inWindow, pro.inWindow], [true, true], `Nicht ganz im Fenster: ${JSON.stringify({ starter, pro })}`);
          assert.ok(starter.right < pro.left, "Pro steht nicht rechts neben Starter");
          assert.deepEqual([starter.top, starter.bottom], [pro.top, pro.bottom], "Die Karten sind nicht auf gleicher Höhe");
        }));

      test(`${size.width}×${size.height}, ${browserLanguage}: Ablauf, Schutz, Tarife und Fragen passen je ganz ins Fenster`, () =>
        onHome({ ...size, browserLanguage }, async (tab) => {
          assert.deepEqual(await tab.evaluate(inPage(`tallerThanWindow(${JSON.stringify(SECTIONS)}, ${ROUNDING_PX})`)), []);
        }));
    }
  }

  for (const browserLanguage of LANGUAGES) {
    test(`${browserLanguage}: In den Tarifen steht am Handy dasselbe wie am Computer`, async () => {
      const readPlans = (tab) => tab.evaluate(inPage("planTexts()"));
      const onLaptop = await onHome({ ...LAPTOP, browserLanguage }, readPlans);
      const onPhone = await onHome({ ...PHONES[0], browserLanguage }, readPlans);
      assert.deepEqual(onPhone, onLaptop);
    });
  }
});
