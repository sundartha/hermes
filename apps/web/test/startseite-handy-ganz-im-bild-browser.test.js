import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { sharedPages } from "./gemeinsame-seite.js";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, isShown, serveSite, startBrowser } from "./neue-seite-im-browser.js";

const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LINKS_IN_FOOTER = 6;
const FINGER_PX = 44;
const CONTRACT_BUTTONS = 2;
const ROUNDING_PX = 2;
const BUBBLES_IN_PROTECTION = 2;
const LOW_PHONE = Object.freeze({ width: 375, height: 553 });
const SMALL_PHONE = Object.freeze({ width: 360, height: 640 });
const PHONE = Object.freeze({ width: 390, height: 664 });
const PHONE_HELD_SIDEWAYS = Object.freeze({ width: 667, height: 375 });
const LANGUAGES = ["en-US", "de-DE"];

function planPlaces() {
  document.getElementById("preise").scrollIntoView({ block: "start", behavior: "instant" });
  const placeOf = (element) => {
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return { left, right, inWindow: left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight };
  };
  const partsOf = (selector) => [...document.querySelectorAll(`#preise ${selector}`)].filter(isShown).map(placeOf);
  return { clocks: partsOf("label"), buttons: partsOf("article a") };
}

function answersThatMakeQuestionsTallerThanWindow(tolerance) {
  const section = document.getElementById("fragen");
  const tooTall = [...section.querySelectorAll("summary")].filter((question) => {
    question.click();
    return section.getBoundingClientRect().height > innerHeight + tolerance;
  });
  return tooTall.map((question) => question.innerText);
}

function bubbleBoxes() {
  const drawing = [...document.querySelectorAll('[data-anker="schutz"] figure svg')].find(isShown);
  return [...drawing.querySelectorAll(".sw-blase")].map((bubble) => {
    const { left, right } = bubble.getBoundingClientRect();
    return { left, right };
  });
}

function wrongAboutWingInClosing() {
  const closing = [...document.querySelectorAll("section")].findLast(isShown);
  closing.scrollIntoView({ block: "start", behavior: "instant" });
  const [area, wing] = [closing, closing.querySelector(".schluss-fluegel")].map((element) => element.getBoundingClientRect());
  const isUnderWing = ({ left, top, right, bottom }) => left < wing.right && right > wing.left && top < wing.bottom && bottom > wing.top;
  const isCovered = (element) => {
    const content = document.createRange();
    content.selectNodeContents(element);
    return [...content.getClientRects()].some(isUnderWing);
  };
  return {
    outsidePx: Math.max(0, Math.round(Math.max(area.top - wing.top, wing.bottom - area.bottom, -wing.left, wing.right - innerWidth))),
    covered: [...closing.querySelectorAll("a, button, h2, p")].filter((element) => isShown(element) && (isCovered(element) || (element.matches("a, button") && isUnderWing(element.getBoundingClientRect())))).map((element) => element.innerText),
  };
}

function footerFields(selector) {
  return [...document.querySelectorAll(`footer ${selector}`)].filter(isShown).map((link) => {
    const { width, height } = link.getBoundingClientRect();
    return { text: link.innerText, width: Math.round(width), height: Math.round(height) };
  });
}

const inPage = (call) => `(() => { ${[isShown, planPlaces, answersThatMakeQuestionsTallerThanWindow, bubbleBoxes, wrongAboutWingInClosing, footerFields].map(String).join("\n")} return ${call}; })()`;

function planTests(onShared) {
  for (const browserLanguage of LANGUAGES) {
    onShared(`375×553, ${browserLanguage}: Die drei Sanduhren stehen nebeneinander und sind samt dem Knopf der gewählten ganz im Bild`, { ...LOW_PHONE, browserLanguage }, async (tab) => {
      const { clocks, buttons } = await tab.evaluate(inPage("planPlaces()"));
      assert.deepEqual(clocks.map(({ inWindow }) => inWindow), [true, true, true], `Nicht ganz im Fenster: ${JSON.stringify(clocks)}`);
      assert.deepEqual(buttons.map(({ inWindow }) => inWindow), [true], `Nicht genau ein Knopf ganz im Fenster: ${JSON.stringify(buttons)}`);
      assert.ok(clocks[0].right <= clocks[1].left && clocks[1].right <= clocks[2].left, `Die Sanduhren stehen nicht nebeneinander: ${JSON.stringify(clocks)}`);
    });
  }
}

function questionTests(onHome) {
  for (const browserLanguage of LANGUAGES) {
    test(`375×553, ${browserLanguage}: Am Handy und im halben Computerfenster passen die Fragen auch mit offener Antwort ganz ins Fenster`, () =>
      onHome({ ...LOW_PHONE, browserLanguage }, async (tab) => {
        assert.deepEqual(await tab.evaluate(inPage(`answersThatMakeQuestionsTallerThanWindow(${ROUNDING_PX})`)), []);
      }));
  }
}

function bubbleTests(onShared) {
  for (const { size, browserLanguage } of [{ size: LOW_PHONE, browserLanguage: "en-US" }, { size: PHONE, browserLanguage: "de-DE" }, { size: SMALL_PHONE, browserLanguage: "de-DE" }]) {
    onShared(`${size.width}×${size.height}, ${browserLanguage}: Am Handy sind im Schutz die Kästen von Frage und Antwort mit allen Rändern im Bild`, { ...size, touch: true, browserLanguage }, async (tab) => {
      const boxes = await tab.evaluate(inPage("bubbleBoxes()"));
      assert.equal(boxes.length, BUBBLES_IN_PROTECTION, "So viele Kästen hat das Bild zum Schutz");
      boxes.forEach(({ left, right }) => assert.ok(left >= 0 && right <= size.width, `Ein Kasten reicht von ${Math.round(left)} bis ${Math.round(right)} px, das Bild von 0 bis ${size.width} px`));
    });
  }
}

function footerTests(onShared) {
  for (const browserLanguage of LANGUAGES) {
    onShared(`375×553, ${browserLanguage}: Am Handy sind die sechs Verweise im Fuß gleich breite Felder, groß genug für den Finger`, { ...LOW_PHONE, browserLanguage }, async (tab) => {
      const fields = await tab.evaluate(inPage('footerFields("nav a")'));
      assert.equal(fields.length, LINKS_IN_FOOTER, JSON.stringify(fields));
      const widths = fields.map(({ width }) => width);
      assert.ok(Math.max(...widths) - Math.min(...widths) <= ROUNDING_PX, `Verschieden breit: ${JSON.stringify(fields)}`);
      assert.deepEqual(fields.filter(({ height }) => height < FINGER_PX), [], `Niedriger als ${FINGER_PX} px`);
    });
  }

  for (const size of [LOW_PHONE, SMALL_PHONE, PHONE_HELD_SIDEWAYS]) {
    onShared(`${size.width}×${size.height}: Am Handy sind „Verträge hier kündigen“ und „Vertrag widerrufen“ im Fuß groß genug für den Finger`, { ...size, browserLanguage: "de-DE" }, async (tab) => {
      const buttons = await tab.evaluate(inPage('footerFields(".fu-recht a")'));
      assert.equal(buttons.length, CONTRACT_BUTTONS, JSON.stringify(buttons));
      assert.deepEqual(buttons.filter(({ height }) => height < FINGER_PX), [], `Niedriger als ${FINGER_PX} px`);
    });
  }
}

function closingWingTests(onShared) {
  for (const { size, browserLanguage } of [{ size: LOW_PHONE, browserLanguage: "en-US" }, { size: LOW_PHONE, browserLanguage: "de-DE" }, { size: SMALL_PHONE, browserLanguage: "de-DE" }]) {
    onShared(`${size.width}×${size.height}, ${browserLanguage}: Der Flügel im Schluss ist ganz zu sehen und liegt weder auf Knopf noch Text`, { ...size, browserLanguage }, async (tab) => {
      assert.deepEqual(await tab.evaluate(inPage("wrongAboutWingInClosing()")), { outsidePx: 0, covered: [] });
    });
  }
}

describe("Startseite: nichts ist angeschnitten", { skip: SKIP }, () => {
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

  async function openHome(options) {
    const tab = await browser.openTab({ ...options, reducedMotion: true });
    assert.equal(await tab.open(HOME), HTTP_OK, "Die gebaute Website hat keine Startseite");
    const necessary = options.browserLanguage === "de-DE" ? "Nur notwendige" : "Necessary only";
    assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", necessary)), `Die Cookie-Frage hat keinen Knopf „${necessary}“`);
    await tab.settle();
    return tab;
  }

  async function onHome(options, visit) {
    const tab = await openHome(options);
    try {
      await visit(tab);
    } finally {
      await tab.close();
    }
  }

  const { onShared, describePages } = sharedPages(openHome);

  planTests(onShared);
  questionTests(onHome);
  bubbleTests(onShared);
  footerTests(onShared);
  closingWingTests(onShared);

  describePages();
});
