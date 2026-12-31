import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { assertClean, findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { chooseLanguage } from "./startseite-im-browser.js";
import { STRINGS } from "../src/lib/i18n.js";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const LAPTOP = Object.freeze({ width: 1440, height: 844 });
const PHONE = Object.freeze({ width: 390, height: 844, touch: true });
const COOKIE_CHOICE = "https://app.sundartha.com/api/cookie-consent";
const GERMAN_HEADLINE = "ruft für dich an.";
const ENGLISH_HEADLINE = "makes your calls.";
const { workDir, distDir } = builtSite();

after(() => removeBuild(workDir));

function withoutScripts(file) {
  const window = new Window({ settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
  return new window.DOMParser().parseFromString(readFileSync(join(distDir, file), "utf8"), "text/html");
}

const oneLine = (text) => text.replace(/\s+/g, " ").trim();
const textOf = (part) => (typeof part === "string" ? part : (part.text ?? ""));
function inGerman(key) {
  const parts = [STRINGS.de[key]].flat();
  return oneLine(parts.map(textOf).join(""));
}

test("Wer /de/ ohne JavaScript liest, wie Suchmaschinen und KI-Assistenten, liest jeden Text auf Deutsch", () => {
  const page = withoutScripts("de/index.html");
  assert.equal(page.documentElement.lang, "de");
  const texts = [...page.querySelectorAll("[data-i18n]")].filter((element) => STRINGS.de[element.dataset.i18n]);
  assert.ok(texts.length > 0, "Auf /de/ steht kein übersetzbarer Text, die Prüfung sucht nichts");
  const wrong = texts.filter((element) => oneLine(element.textContent) !== inGerman(element.dataset.i18n)).map((element) => `${element.dataset.i18n}: ${oneLine(element.textContent)}`);
  assert.deepEqual(wrong, []);
});

for (const file of ["index.html", "de/index.html"]) {
  test(`${file}: Suchmaschinen finden die englische und die deutsche Adresse der Startseite`, () => {
    const links = [...withoutScripts(file).querySelectorAll('link[rel="alternate"][hreflang]')];
    assert.deepEqual(
      links.map((link) => [link.getAttribute("hreflang"), link.getAttribute("href")]),
      [
        ["en", "https://sundartha.com/"],
        ["de", "https://sundartha.com/de/"],
        ["x-default", "https://sundartha.com/"],
      ],
    );
  });
}

test("Auf /de/ führen Marke, Preise und Fragen zu /de/ und nicht auf die englische Adresse", () => {
  const links = [...withoutScripts("de/index.html").querySelectorAll("a[href]")].map((link) => link.getAttribute("href"));
  assert.deepEqual(links.filter((href) => href === "/" || href.startsWith("/#")), []);
  for (const href of ["/de/", "/de/#preise", "/de/#fragen"]) assert.ok(links.includes(href), `Auf /de/ fehlt der Link ${href}`);
});

test("Auf /de/ führen die Tarif-Knöpfe auch ohne JavaScript zur deutschen Bezahlseite", () => {
  const links = [...withoutScripts("de/index.html").querySelectorAll('a[href*="/app/bezahlen"]')].map((link) => link.getAttribute("href"));
  assert.deepEqual(links, [
    "https://app.sundartha.com/app/bezahlen?tarif=starter&sprache=de",
    "https://app.sundartha.com/app/bezahlen?tarif=plus&sprache=de",
    "https://app.sundartha.com/app/bezahlen?tarif=business&sprache=de",
  ]);
});

describe("Die deutsche Startseite im Browser", { skip: SKIP }, () => {
  let server;
  let browser;

  before(async () => {
    server = await serveSite(distDir);
    browser = await startBrowser(CHROME, server.origin);
  });
  after(async () => {
    await browser?.stop();
    await server?.close();
  });

  async function on(visitor, visit) {
    const tab = await browser.openTab(visitor);
    try {
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  const headline = (tab) => tab.evaluate(`document.querySelector('[data-i18n="start.ruftAn"]').textContent.trim()`);

  for (const size of [LAPTOP, PHONE]) {
    test(`${size.width}×${size.height}: /de/ bleibt auch für einen englischen Browser deutsch`, () =>
      on({ ...size, browserLanguage: "en-US" }, async (tab) => {
        await tab.open("/de/");
        assert.equal(await headline(tab), GERMAN_HEADLINE);
        assert.equal(await tab.evaluate("document.documentElement.lang"), "de");
        await assertClean(tab, { erlaubt: [COOKIE_CHOICE] });
      }));
  }

  test("Der Knopf EN führt von /de/ auf die englische Startseite, auch in einem deutschen Browser", () =>
    on({ ...LAPTOP, browserLanguage: "de-DE" }, async (tab) => {
      await tab.open("/de/");
      await chooseLanguage(tab, "en");
      await tab.until("Die englische Startseite ist offen", `location.pathname === "/" && document.documentElement.lang === "en"`);
      await tab.settle();
      assert.equal(await headline(tab), ENGLISH_HEADLINE);
    }));

  test("Unter / liest ein deutscher Browser weiter Deutsch", () =>
    on({ ...LAPTOP, browserLanguage: "de-DE" }, async (tab) => {
      await tab.open("/");
      assert.equal(await headline(tab), GERMAN_HEADLINE);
    }));
});
