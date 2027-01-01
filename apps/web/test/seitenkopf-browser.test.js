import assert from "node:assert/strict";
import { after, before, describe } from "node:test";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { resizablePages } from "./gemeinsame-seite.js";
import { findChrome, isShown, serveSite, startBrowser, statusExpectedAt } from "./neue-seite-im-browser.js";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const SAME_LINE_PX = 1;

const SIZES = [
  { width: 1800, height: 1000 },
  { width: 1440, height: 815 },
  { width: 1280, height: 720 },
  { width: 900, height: 815 },
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
  { width: 402, height: 714 },
  { width: 375, height: 553 },
  { width: 874, height: 402 },
];

const PAGES = [
  { path: "/impressum", browserLanguage: "de-DE", heading: "Impressum" },
  { path: "/impressum", browserLanguage: "en-US", heading: "Imprint" },
  { path: "/datenschutz", browserLanguage: "de-DE", heading: "Datenschutz" },
  { path: "/datenschutz", browserLanguage: "en-US", heading: "Privacy" },
  { path: "/agb", browserLanguage: "de-DE", heading: "Allgemeine Geschäftsbedingungen" },
  { path: "/agb", browserLanguage: "en-US", heading: "General Terms and Conditions" },
];

const LOGO_AND_HEADING = `(() => {
  const isShown = ${isShown};
  const logo = [...document.querySelectorAll("header a:has(img)")].find(isShown);
  const heading = [...document.querySelectorAll("main h1")].find(isShown);
  const letters = document.createRange();
  letters.selectNodeContents(heading);
  return { heading: heading.innerText.trim(), logoLeft: logo.getBoundingClientRect().left, headingLeft: letters.getBoundingClientRect().left };
})()`;
const SIDEWAYS_PX = "document.documentElement.scrollWidth - document.documentElement.clientWidth";

describe("Seitenkopf: Überschrift und Logo stehen auf einer Linie", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = builtSite();
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  const { onResized, describePages } = resizablePages(async ({ path, size, browserLanguage }) => {
    const tab = await browser.openTab({ ...size, browserLanguage, reducedMotion: true });
    assert.equal(await tab.open(path), statusExpectedAt(path), `Die gebaute Website hat keine Seite ${path}`);
    return tab;
  });

  for (const { path, browserLanguage, heading } of PAGES) {
    for (const size of SIZES) {
      const where = `Auf ${path} bei ${size.width} × ${size.height}, Browser spricht ${browserLanguage},`;

      onResized(`${where} beginnt die Überschrift „${heading}“ auf derselben Linie wie das Logo`, { path, browserLanguage, size }, async (tab) => {
        const seen = await tab.evaluate(LOGO_AND_HEADING);
        assert.equal(seen.heading, heading, "Überschrift der Seite");
        const apart = Math.abs(seen.headingLeft - seen.logoLeft);
        assert.ok(apart <= SAME_LINE_PX, `Das Logo beginnt bei ${seen.logoLeft} px, die Überschrift bei ${seen.headingLeft} px. Erlaubt ist höchstens ${SAME_LINE_PX} px Unterschied`);
      });

      onResized(`${where} lässt sich die Seite nicht seitlich rollen`, { path, browserLanguage, size }, async (tab) => {
        assert.equal(await tab.evaluate(SIDEWAYS_PX), 0, "So viele px lässt sich die Seite seitlich schieben");
      });
    }
  }

  describePages();
});
