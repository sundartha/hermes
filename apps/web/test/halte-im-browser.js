import assert from "node:assert/strict";
import { after, before, describe } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { HALF } from "./startseite-im-browser.js";

export const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const TOUCH_SCREEN = `matchMedia("(pointer: coarse)").matches`;

export function partAt(top) {
  const PARTS = {
    Startbildschirm: 'header, [data-fassung="desktop"] [data-anker="top"]',
    Geschichte: '[data-geschichte="desktop"]',
    Ablauf: "#loslegen",
    Schutz: "#schutz",
    Tarife: "#preise",
    Fragen: "#fragen",
    Wünsche: "#wuensche",
    "Schluss mit Fuß": '[data-fassung="desktop"] > :last-child, .borte, footer',
  };
  const hit = document.elementFromPoint(innerWidth / HALF, top);
  return Object.keys(PARTS).find((name) => hit?.closest(PARTS[name])) ?? `dazwischen (${hit?.cloneNode().outerHTML})`;
}

export function describeHome(title, tests) {
  describe(title, { skip: SKIP }, () => {
    let site;
    let server;
    let browser;

    before(async () => {
      site = buildSite("startseite-halte-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: "https://app.sundartha.com" } });
      server = await serveSite(site.distDir);
      browser = await startBrowser(CHROME, server.origin);
    });

    after(async () => {
      await browser?.stop();
      await server?.close();
      removeBuild(site?.workDir);
    });

    tests(async (options, check) => {
      const tab = await browser.openTab(options);
      try {
        assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
        assert.equal(await tab.evaluate(TOUCH_SCREEN), Boolean(options.touch), "Der Browser stellt das falsche Gerät nach (true = Touchscreen, false = Computer), der Test misst nichts");
        assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
        await tab.settle();
        await check(tab);
        assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
      } finally {
        await tab.close();
      }
    });
  });
}
