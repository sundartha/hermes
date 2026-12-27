import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { STRINGS } from "../src/lib/i18n.js";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { callTools } from "./gespraech-im-browser.js";
import { findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { chooseLanguage, DESKTOP_VERSION } from "./startseite-im-browser.js";

const APP = "https://app.sundartha.com";
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const STORY = `document.querySelector('[data-geschichte="desktop"]')`;
const SOUND = `[...${STORY}.querySelectorAll("button")].find((button) => ${JSON.stringify([STRINGS.en["tag.mitTon"], STRINGS.de["tag.mitTon"]])}.includes(button.textContent.trim()))`;
const HEARD_IN_STORY = `window.heard.filter((clip) => clip.startsWith("/assets/geschichte-ton/")).map((clip) => clip.split("/").at(-1))`;

const LISTEN_INSTEAD_OF_PLAYING = `window.heard = [];
HTMLMediaElement.prototype.play = function play() {
  const { src } = this;
  if (!this.muted) window.heard.push(new URL(src).pathname);
  if (!this.muted) setTimeout(() => this.src === src && this.dispatchEvent(new Event("ended")), 50);
  return Promise.resolve();
};
HTMLMediaElement.prototype.pause = () => {};`;

const scrollUntilOpen = (line) => `new Promise((resolve, reject) => {
  const story = ${STORY};
  const bubble = story.querySelector('[data-blase="${line}"]');
  const end = story.getBoundingClientRect().bottom + scrollY;
  const step = () => {
    if (!bubble.hidden) return resolve(true);
    if (scrollY + innerHeight >= end) return reject(new Error("Die Sprechblase ${line} geht nicht auf"));
    scrollBy({ top: innerHeight / 10, behavior: "instant" });
    setTimeout(step, 30);
  };
  scrollTo({ top: Math.max(scrollY, story.getBoundingClientRect().top + scrollY), behavior: "instant" });
  step();
})`;

describe("Startseite: Die Figuren der Geschichte sprechen", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;
  const phone = callTools(DESKTOP_VERSION, { phoneInWindow: "center" });

  before(async () => {
    site = buildSite("geschichte-stimmen-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: APP } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function inTab(visit) {
    const tab = await browser.openTab({ width: 1280, height: 800, beforeScripts: [LISTEN_INSTEAD_OF_PLAYING] });
    try {
      await phone.openRingingPhone(tab);
      await visit(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    } finally {
      await tab.close();
    }
  }

  const heardAll = (tab, clips) => tab.until(`Man hört ${clips.join(", ")}`, `JSON.stringify(${HEARD_IN_STORY}) === ${JSON.stringify(JSON.stringify(clips))}`);

  test("Ohne Zutun bleibt die Geschichte stumm. Nach „With sound“ hört man die Sätze der Szene nacheinander, nach dem Abstellen keinen mehr", () =>
    inTab(async (tab) => {
      await tab.evaluate(scrollUntilOpen("a1"));
      assert.equal(await tab.evaluate(`${SOUND}.getAttribute("aria-pressed")`), "false", "Der Ton ist schon an");
      assert.deepEqual(await tab.evaluate(HEARD_IN_STORY), [], "Die Geschichte spricht ungefragt");
      await tab.evaluate(`${SOUND}.click()`);
      await tab.evaluate(scrollUntilOpen("a3"));
      await heardAll(tab, ["en-a1.mp3", "en-a2.mp3", "en-a3.mp3"]);
      await tab.evaluate(`${SOUND}.click()`);
      await tab.evaluate(scrollUntilOpen("b2"));
      await tab.settle();
      assert.deepEqual(await tab.evaluate(HEARD_IN_STORY), ["en-a1.mp3", "en-a2.mp3", "en-a3.mp3"], "Nach dem Abstellen spricht noch jemand");
    }));

  test("Wer den Beispielanruf mit Ton gehört hat, hört auch die Geschichte, in der Sprache der Seite", () =>
    inTab(async (tab) => {
      await chooseLanguage(tab, "de");
      await phone.waitUntilRinging(tab, "de");
      await phone.answerAtOnce(tab, "de");
      await tab.until("Am Telefon spricht jemand", "window.heard.length > 0");
      await tab.evaluate(scrollUntilOpen("a1"));
      await heardAll(tab, ["de-a1.mp3"]);
    }));
});
