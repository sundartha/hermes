import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { STRINGS } from "../src/lib/i18n.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { sharedPages } from "./gemeinsame-seite.js";
import { callTools } from "./gespraech-im-browser.js";
import { findChrome, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { chooseLanguage, DESKTOP_VERSION } from "./startseite-im-browser.js";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const STORY = `document.querySelector('[data-geschichte="desktop"]')`;
const SOUND = `[...${STORY}.querySelectorAll("button")].find((button) => ${JSON.stringify([STRINGS.en["tag.mitTon"], STRINGS.de["tag.mitTon"]])}.includes(button.textContent.trim()))`;
const PLAY = `[...${STORY}.querySelectorAll("button")].find((button) => button.textContent.includes(${JSON.stringify(STRINGS.en["tag.abspielen"])}))`;
const HEARD_IN_STORY = `window.heard.filter((clip) => clip.startsWith("/assets/geschichte-ton/")).map((clip) => clip.split("/").at(-1))`;

const LISTEN_INSTEAD_OF_PLAYING = `window.heard = [];
HTMLMediaElement.prototype.play = function play() {
  const { src } = this;
  if (!this.muted) window.heard.push(new URL(src).pathname);
  if (!this.muted) setTimeout(() => this.src === src && this.dispatchEvent(new Event("ended")), 50);
  return Promise.resolve();
};
HTMLMediaElement.prototype.pause = () => {};`;

const TEN_TIMES_FASTER = `(() => {
  const realNow = performance.now.bind(performance);
  const realFrame = requestAnimationFrame.bind(window);
  performance.now = () => realNow() * 10;
  window.requestAnimationFrame = (draw) => realFrame((time) => draw(time * 10));
})();`;

const COMPUTER = Object.freeze({ width: 1280, height: 800 });
const SCENES = { title: 0, bedroom: 1, tavern: 2, senate: 3 };
const LAST_STOP = 5;

const goTo = (scene) => `(() => {
  const story = ${STORY};
  const top = story.getBoundingClientRect().top + scrollY;
  scrollTo({ top: top + (story.offsetHeight - innerHeight) * ${scene / LAST_STOP}, behavior: "instant" });
})()`;
const openBubbles = `[...${STORY}.querySelectorAll("[data-blase]")].filter((bubble) => !bubble.hidden).map((bubble) => bubble.dataset.blase)`;

describe("Startseite: Die Figuren der Geschichte sprechen", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;
  const phone = callTools(DESKTOP_VERSION, { phoneInWindow: "center" });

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

  const openTab = (size) => browser.openTab({ ...size, beforeScripts: [LISTEN_INSTEAD_OF_PLAYING, TEN_TIMES_FASTER] });

  async function inTab(visit, size = COMPUTER) {
    const tab = await openTab(size);
    try {
      await phone.openRingingPhone(tab);
      await visit(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    } finally {
      await tab.close();
    }
  }

  const { onShared, describePages } = sharedPages(async (size) => {
    const tab = await openTab(size);
    await phone.openRingingPhone(tab);
    return tab;
  });

  const withoutSound = (name, check) =>
    onShared(name, COMPUTER, async (tab) => {
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    });

  const heardAll = (tab, clips) => tab.until(`Man hört ${clips.join(", ")}`, `JSON.stringify(${HEARD_IN_STORY}) === ${JSON.stringify(JSON.stringify(clips))}`);

  const standsStill = (tab, bubbles) => tab.until(`Zu lesen sind ${bubbles.join(" und ")}`, `JSON.stringify(${openBubbles}) === ${JSON.stringify(JSON.stringify(bubbles))}`);

  withoutSound("Das Gespräch einer Szene läuft ohne Zutun bis zum Ende durch, stumm, solange niemand den Ton anstellt", async (tab) => {
    await tab.evaluate(goTo(SCENES.bedroom));
    await tab.until("Der erste Satz ist zu lesen", `${openBubbles}.includes("a1")`);
    assert.equal(await tab.evaluate(`${SOUND}.getAttribute("aria-pressed")`), "false", "Der Ton ist schon an");
    await standsStill(tab, ["a2", "a3"]);
    assert.deepEqual(await tab.evaluate(HEARD_IN_STORY), [], "Die Geschichte spricht ungefragt");
  });

  test("Mit „With sound“ beginnt das Gespräch von vorn, beim Weitergehen bricht es ab und das nächste beginnt, nach dem Abstellen spricht niemand mehr", () =>
    inTab(async (tab) => {
      await tab.evaluate(goTo(SCENES.bedroom));
      await tab.until("Der zweite Satz ist zu lesen", `${openBubbles}.includes("a2")`);
      await tab.evaluate(`${SOUND}.click()`);
      await heardAll(tab, ["en-a1.mp3", "en-a2.mp3"]);
      await tab.evaluate(goTo(SCENES.tavern));
      await heardAll(tab, ["en-a1.mp3", "en-a2.mp3", "en-b1.mp3"]);
      await tab.evaluate(`${SOUND}.click()`);
      await tab.until("Der Koch antwortet", `${openBubbles}.includes("b2")`);
      assert.deepEqual(await tab.evaluate(HEARD_IN_STORY), ["en-a1.mp3", "en-a2.mp3", "en-b1.mp3"], "Nach dem Abstellen spricht noch jemand");
    }));

  test("Wer den Beispielanruf mit Ton gehört hat, hört auch die Geschichte, in der Sprache der Seite", () =>
    inTab(async (tab) => {
      await chooseLanguage(tab, "de");
      await phone.waitUntilRinging(tab, "de");
      await phone.answerAtOnce(tab, "de");
      await tab.until("Am Telefon spricht jemand", "window.heard.length > 0");
      await tab.evaluate(goTo(SCENES.bedroom));
      await heardAll(tab, ["de-a1.mp3"]);
    }));

  test("Nach einem Druck auf „Play the story“ hört man das Gespräch der Szene und danach das der nächsten, ohne dass jemand scrollt", () =>
    inTab(async (tab) => {
      await tab.evaluate(goTo(SCENES.bedroom));
      await tab.until("„Play the story“ ist zu sehen", `${PLAY}.checkVisibility({ visibilityProperty: true, opacityProperty: true })`);
      await tab.evaluate(`${PLAY}.click()`);
      await heardAll(tab, ["en-a1.mp3", "en-a2.mp3", "en-a3.mp3", "en-b1.mp3"]);
    }));

  test("Wer den Ton abgestellt hat, sieht nach „Play the story“ die Geschichte weiter stumm", () =>
    inTab(async (tab) => {
      await tab.evaluate(goTo(SCENES.bedroom));
      await tab.evaluate(`${SOUND}.click()`);
      await heardAll(tab, ["en-a1.mp3"]);
      await tab.evaluate(`${SOUND}.click()`);
      await tab.evaluate(`${PLAY}.click()`);
      await tab.until("Die Geschichte ist in der Taverne", `${openBubbles}.includes("b1")`);
      assert.deepEqual(await tab.evaluate(HEARD_IN_STORY), ["en-a1.mp3"], "Nach dem Abstellen spricht noch jemand");
      assert.equal(await tab.evaluate(`${SOUND}.getAttribute("aria-pressed")`), "false", "Der Ton ist wieder an");
    }));

  withoutSound("Im Senat zeigt Caesars Telefon dieselbe Uhrzeit wie das Schild oben links", async (tab) => {
    await tab.evaluate(goTo(SCENES.senate));
    await tab.until("Caesar spricht im Senat", `${openBubbles}.includes("c1")`);
    const [sign, lockScreen, statusBar] = await tab.evaluate(`['[data-teil="uhrzeit"]', '[data-teil="telefon-kleopatra"] .fp-ruhe b', '[data-teil="telefon-kleopatra"] .fp-st'].map((clock) => ${STORY}.querySelector(clock).textContent)`);
    assert.deepEqual({ lockScreen, statusBar }, { lockScreen: sign, statusBar: sign });
  });

  test("Auf einem quer gehaltenen Handy steht „With sound“ schon beim Titel der Geschichte da", () =>
    inTab(
      async (tab) => {
        await tab.evaluate(goTo(SCENES.title));
        await tab.until("„With sound“ ist zu sehen", `${SOUND}.checkVisibility({ visibilityProperty: true, opacityProperty: true })`);
      },
      { width: 844, height: 390 },
    ));

  describePages();
});
