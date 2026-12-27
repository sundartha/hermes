import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { goToScene, STORY_CLOCK, TAVERN } from "./anrufkarte-im-browser.js";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { findChrome, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { inPage } from "./startseite-im-browser.js";

const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const BEDROOM = 1;
const BROWSER_LANGUAGE = Object.freeze({ en: "en-US", de: "de-DE" });
const FIRST_SENTENCE = Object.freeze({ bedroom: "Good morning, Caesar.", tavern: "Hello, this is Hermes." });

const bubbleWith = (sentence) => `[...document.querySelectorAll("[data-geschichte] [data-blase]")].some((bubble) => (${isShown})(bubble) && bubble.innerText.replace(/\\s+/gu, " ").includes("${sentence}"))`;

function widthOutsideNote() {
  const note = document.querySelector("[data-geschichte] .zt").getBoundingClientRect();
  const heading = document.createRange();
  heading.selectNodeContents(document.querySelector("[data-geschichte] .zt-kopf"));
  const { right } = heading.getBoundingClientRect();
  return Math.max(0, Math.round(right - note.right), Math.round(note.right - innerWidth));
}

function watchPhone(name, neighbour) {
  const boxOf = (part) => document.querySelector(`[data-geschichte] [data-teil="${part}"]`);
  const [phone, card] = [boxOf(name), boxOf(neighbour)];
  window.cutPhone = new Set();
  const look = () => {
    const [front, back] = [card.getBoundingClientRect(), phone.getBoundingClientRect()];
    const isInWindow = back.left < innerWidth && back.right > 0;
    const overlap = Math.min(front.right, back.right) - Math.max(front.left, back.left);
    if (isInWindow && isShown(card) && overlap > 1 && front.bottom > back.top) window.cutPhone.add(`${Math.round(overlap)} px`);
    requestAnimationFrame(look);
  };
  look();
}

function hiddenPartOfPhone(name) {
  const { left, right } = document.querySelector(`[data-geschichte] [data-teil="${name}"]`).getBoundingClientRect();
  return right <= 0 ? 0 : Math.max(0, Math.round(-left));
}

describe("Startseite: In der Geschichte ist hochkant nichts angeschnitten", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("geschichte-ganz-im-bild-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: "https://app.sundartha.com" } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function openStory(context, options) {
    const tab = await browser.openTab({ beforeScripts: [STORY_CLOCK], ...options });
    context.after(() => tab.close());
    assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
    return tab;
  }

  for (const size of [{ width: 320, height: 454 }, { width: 375, height: 553 }]) {
    for (const lang of ["en", "de"]) {
      test(`${size.width}×${size.height}: Die Überschrift des Zettels mit den Aufgaben steht ganz auf dem Zettel (${lang})`, async (context) => {
        const tab = await openStory(context, { ...size, browserLanguage: BROWSER_LANGUAGE[lang] });
        await goToScene(tab, TAVERN);
        await tab.until("Der Zettel hängt da", `(${isShown})(document.querySelector("[data-geschichte] .zt"))`);
        assert.equal(await tab.evaluate(inPage("widthOutsideNote()", { functions: [widthOutsideNote] })), 0, "So viele Pixel ragen über den Rand");
      });
    }
  }

  for (const size of [{ width: 360, height: 640 }, { width: 390, height: 664 }, { width: 500, height: 860 }]) {
    test(`${size.width}×${size.height}: Die Karte des Anrufs liegt bis zum ersten Satz nie auf dem Telefon des Kochs`, async (context) => {
      const tab = await openStory(context, size);
      await tab.evaluate(inPage(`watchPhone("telefon-koch", "hermes-fenster")`, { functions: [isShown, watchPhone] }));
      await goToScene(tab, TAVERN);
      await tab.until("Hermes sagt den ersten Satz", bubbleWith(FIRST_SENTENCE.tavern));
      assert.deepEqual(await tab.evaluate("[...window.cutPhone]"), [], "So weit lag die Karte auf dem Telefon");
    });
  }

  for (const size of [{ width: 740, height: 990 }, { width: 820, height: 1106 }]) {
    test(`${size.width}×${size.height}: Im Schlafzimmer ist Caesars Telefon beim ersten Satz nicht angeschnitten`, async (context) => {
      const tab = await openStory(context, size);
      await goToScene(tab, BEDROOM);
      await tab.until("Der Assistent sagt den ersten Satz", bubbleWith(FIRST_SENTENCE.bedroom));
      assert.equal(await tab.evaluate(inPage(`hiddenPartOfPhone("tagesplan")`, { functions: [hiddenPartOfPhone] })), 0, "So viele Pixel fehlen links");
    });
  }
});
