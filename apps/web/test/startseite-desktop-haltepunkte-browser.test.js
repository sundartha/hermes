import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { clickByText, findChrome, serveSite, startBrowser, whenScrollingRests } from "./neue-seite-im-browser.js";
import { DESKTOP_VERSION, HALF, inPage, sceneStops, scrollToSection } from "./startseite-im-browser.js";

const HOME = "/";
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const LAPTOP = Object.freeze({ width: 1440, height: 900 });
const OTHER_SCREENS = [{ width: 1920, height: 1080 }, { width: 1440, height: 1100 }];
const VERY_LOW_WINDOW = Object.freeze({ width: 1366, height: 420 });
const NARROW_WINDOW = Object.freeze({ width: 500, height: 900 });
const HALF_WINDOW = Object.freeze({ width: 740, height: 900 });
const WHEEL_TURN_PX = 100;
const MOST_TURNS = 60;
const ROUNDING_PX = 2;
const FREE_TURN_PX = 40;
const MOST_TABS = 60;
const LAST_PART = "Schluss mit Fuß";
const PARTS_AFTER_STORY = ["Ablauf", "Schutz", "Tarife", "Fragen", LAST_PART];

function partAt(top) {
  const PARTS = {
    Startbildschirm: 'header, [data-fassung="desktop"] [data-anker="top"]',
    Geschichte: '[data-geschichte="desktop"]',
    Ablauf: "#loslegen",
    Schutz: "#schutz",
    Tarife: "#preise",
    Fragen: "#fragen",
    "Schluss mit Fuß": '[data-fassung="desktop"] > :last-child, .borte, footer',
  };
  const hit = document.elementFromPoint(innerWidth / HALF, top);
  return Object.keys(PARTS).find((name) => hit?.closest(PARTS[name])) ?? "Zierband";
}

function focusedControl() {
  const element = document.activeElement;
  const { top, bottom } = element.getBoundingClientRect();
  return { name: element.getAttribute("aria-label") ?? element.innerText, inWindow: bottom > 0 && top < innerHeight, inFooter: element.closest("footer") !== null, control: element.matches("a, button, input, summary") };
}

function controlsFrom(id) {
  const sections = [document.getElementById(id)];
  while (sections.at(-1).nextElementSibling) sections.push(sections.at(-1).nextElementSibling);
  return sections.flatMap((section) => [...section.querySelectorAll('a[href], button:not(:disabled):not([tabindex="-1"])')]).filter((element) => element.checkVisibility({ visibilityProperty: true })).map((element) => element.getAttribute("aria-label") ?? element.innerText);
}

function whatIsInWindow() {
  const INSIDE_PX = 3;
  const nextScene = Math.min(...sceneStops().map((scene) => Math.abs(scene - scrollY)));
  return { place: scrollY, upper: partAt(INSIDE_PX), lower: partAt(innerHeight - INSIDE_PX), nextScene, end: document.documentElement.scrollHeight - innerHeight };
}

const FUNCTIONS = [partAt, whatIsInWindow, whenScrollingRests, sceneStops, focusedControl, controlsFrom];
const ask = (tab, call) => tab.evaluate(inPage(call, { scope: DESKTOP_VERSION, functions: FUNCTIONS }));

async function turnAndLook(tab, distanceDown) {
  await tab.turnWheel(-distanceDown);
  return ask(tab, "whatIsInWindow()");
}

async function turnThroughPage(tab, distanceDown) {
  const stops = [await ask(tab, "whatIsInWindow()")];
  for (let turn = 0; turn < MOST_TURNS; turn += 1) {
    const stop = await turnAndLook(tab, distanceDown);
    if (stop.place === stops.at(-1).place) return stops;
    stops.push(stop);
  }
  throw new Error(`Nach ${MOST_TURNS} Drehungen am Mausrad ist das Ende nicht erreicht`);
}

function assertWholeParts(stops) {
  const between = stops.filter(({ upper, lower }) => upper !== lower).map(({ place, upper, lower }) => `${Math.round(place)} px: oben „${upper}“, unten „${lower}“`);
  assert.deepEqual(between, [], "Die Seite bleibt zwischen zwei Abschnitten stehen");
  assert.deepEqual(stops.filter(({ upper, nextScene }) => upper === "Geschichte" && nextScene > ROUNDING_PX).map(({ place }) => Math.round(place)), [], "Die Geschichte bleibt zwischen zwei Szenen stehen");
}

function assertEveryPartToTheEnd(stops) {
  const { place, end } = stops.at(-1);
  assert.ok(Math.abs(end - place) <= ROUNDING_PX, `Die Seite bleibt ${Math.round(end - place)} px vor ihrem Ende stehen`);
  const seen = stops.map(({ upper }) => upper);
  assert.deepEqual(seen.slice(seen.lastIndexOf("Geschichte") + 1), PARTS_AFTER_STORY, "Nach der Geschichte kommt nicht jeder Abschnitt genau einmal");
}

function stopTests(onComputer) {
  test("Mit jeder Drehung am Mausrad füllt genau ein Abschnitt oder eine Szene das Fenster, bis zum Seitenende und an denselben Stellen zurück", () =>
    onComputer(LAPTOP, async (tab) => {
      const down = await turnThroughPage(tab, WHEEL_TURN_PX);
      assertWholeParts(down);
      assertEveryPartToTheEnd(down);
      const up = await turnThroughPage(tab, -WHEEL_TURN_PX);
      const places = (stops) => stops.map(({ place }) => Math.round(place));
      assert.deepEqual(places(up).reverse(), places(down));
    }));

  for (const size of OTHER_SCREENS) {
    test(`${size.width}×${size.height}: Auch nach der Geschichte füllt an jedem Halt genau ein Abschnitt das Fenster`, () =>
      onComputer(size, async (tab) => {
        await scrollToSection(tab, "loslegen");
        await turnAndLook(tab, -WHEEL_TURN_PX);
        const stops = await turnThroughPage(tab, WHEEL_TURN_PX);
        assertWholeParts(stops);
        assertEveryPartToTheEnd(stops);
      }));
  }

  test("500×900: Auch im schmalen Fenster steht an jedem Halt nur ein Abschnitt im Bild, und alle kommen der Reihe nach", () =>
    onComputer(NARROW_WINDOW, async (tab) => {
      await scrollToSection(tab, "loslegen");
      await turnAndLook(tab, -WHEEL_TURN_PX);
      const stops = await turnThroughPage(tab, WHEEL_TURN_PX);
      assertWholeParts(stops);
      const parts = stops.map(({ upper }) => upper);
      assert.deepEqual(parts.filter((part, index) => part !== parts[index - 1] && part !== "Geschichte"), PARTS_AFTER_STORY);
    }));
}

function resizeTests(onComputer) {
  const WAYS_DOWN = { "mit dem Mausrad": (tab) => turnThroughPage(tab, WHEEL_TURN_PX), "mit der Taste Ende": (tab) => pressAndLook(tab, "End") };
  for (const [how, goDown] of Object.entries(WAYS_DOWN)) {
    test(`Wer ${how} ans Seitenende kommt und das Fenster halbiert, bleibt am Seitenende`, () =>
      onComputer(LAPTOP, async (tab) => {
        await scrollToSection(tab, "fragen");
        await goDown(tab);
        await tab.resize(HALF_WINDOW);
        await ask(tab, "whenScrollingRests()");
        const { place, end } = await ask(tab, "whatIsInWindow()");
        assert.equal(Math.round(place), end);
      }));
  }
}

async function goToScene(tab, place) {
  await tab.evaluate(`scrollTo({ top: ${place}, behavior: "instant" })`);
  await ask(tab, "whenScrollingRests()");
}

async function pressAndLook(tab, key) {
  await tab.press(key);
  return Math.round(await ask(tab, "whenScrollingRests()"));
}

function keyTests(onComputer) {
  test("Wer den Cookie-Hinweis wegklickt und Tab drückt, beginnt oben auf der Seite", () =>
    onComputer(LAPTOP, async (tab) => {
      assert.equal(await pressAndLook(tab, "Tab"), 0);
      assert.equal((await ask(tab, "focusedControl()")).name, "Skip to content");
    }));

  for (const [name, key] of Object.entries({ "die Leertaste": "Space", Tab: "Tab", "Pfeil nach unten": "ArrowDown" })) {
    test(`Jeder Druck auf ${name} führt genau an den Anfang der nächsten Szene`, () =>
      onComputer(LAPTOP, async (tab) => {
        const scenes = await ask(tab, "sceneStops()");
        await goToScene(tab, scenes[0]);
        const places = [scenes[0]];
        while (places.length < scenes.length) places.push(await pressAndLook(tab, key));
        assert.deepEqual(places, scenes);
      }));
  }

  test("Umschalt+Tab führt Szene für Szene zurück", () =>
    onComputer(LAPTOP, async (tab) => {
      const scenes = await ask(tab, "sceneStops()");
      await goToScene(tab, scenes.at(-1));
      const places = [scenes.at(-1)];
      while (places.length < scenes.length - 1) places.push(await pressAndLook(tab, "BackTab"));
      assert.deepEqual(places, scenes.slice(1).toReversed());
    }));

  test("Wer „With sound“ angeklickt hat, kommt mit der Leertaste trotzdem zur nächsten Szene, und der Ton bleibt an", () =>
    onComputer(LAPTOP, async (tab) => {
      const [, second, third] = await ask(tab, "sceneStops()");
      await goToScene(tab, second);
      const sound = `document.querySelector('[data-geschichte="desktop"] button[aria-pressed]')`;
      const { left, top, width, height } = await tab.evaluate(`${sound}.getBoundingClientRect().toJSON()`);
      await tab.clickAt(left + width / HALF, top + height / HALF);
      assert.equal(await tab.evaluate(`${sound}.getAttribute("aria-pressed")`), "true", "Der Klick schaltet den Ton nicht ein");
      assert.equal(await pressAndLook(tab, "Space"), third);
      assert.equal(await tab.evaluate(`${sound}.getAttribute("aria-pressed")`), "true", "Die Leertaste hat den Ton wieder ausgeschaltet");
    }));

  test("Nach der letzten Szene erreicht man mit Tab jeden Knopf bis zum Seitenende, und jeder ist im Bild", () =>
    onComputer(LAPTOP, async (tab) => {
      const scenes = await ask(tab, "sceneStops()");
      await goToScene(tab, scenes.at(-1));
      const reached = [];
      for (let press = 0; press < MOST_TABS; press += 1) {
        await pressAndLook(tab, "Tab");
        const focus = await ask(tab, "focusedControl()");
        if (reached.length > 0 && !focus.control) break;
        reached.push(focus);
      }
      assert.deepEqual(reached.filter(({ inWindow }) => !inWindow).map(({ name }) => name), [], "Diese Knöpfe sind beim Durchgehen nicht im Bild");
      const names = reached.map(({ name }) => name);
      const wanted = await ask(tab, `controlsFrom("schutz")`);
      assert.deepEqual(wanted.filter((name) => !names.includes(name)), [], "Diese Knöpfe erreicht Tab nicht");
      assert.ok(reached.at(-1).inFooter, `Tab endet bei „${names.at(-1)}“ statt in der Fußzeile`);
    }));
}

function freeTests(onComputer) {
  test("Ist ein Abschnitt viel höher als das Fenster, scrollt man in ihm frei und erreicht sein unteres Ende", () =>
    onComputer(VERY_LOW_WINDOW, async (tab) => {
      await scrollToSection(tab, "preise");
      const start = await ask(tab, "whatIsInWindow()");
      const near = await turnAndLook(tab, FREE_TURN_PX);
      assert.ok(Math.abs(near.place - start.place - FREE_TURN_PX) <= ROUNDING_PX, `Die Seite steht ${Math.round(near.place - start.place)} px weiter statt ${FREE_TURN_PX} px`);
      const bottom = await turnAndLook(tab, WHEEL_TURN_PX);
      assert.deepEqual([bottom.upper, bottom.lower], ["Tarife", "Tarife"]);
    }));

  test("Wer weniger Bewegung eingestellt hat, bleibt dort stehen, wohin er gedreht hat", () =>
    onComputer({ ...LAPTOP, reducedMotion: true }, async (tab) => {
      const { place } = await turnAndLook(tab, WHEEL_TURN_PX);
      assert.equal(Math.round(place), WHEEL_TURN_PX);
    }));
}

describe("Startseite am Desktop: Haltepunkte beim Scrollen", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-desktop-haltepunkte-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: "https://app.sundartha.com" } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function onComputer(options, check) {
    const tab = await browser.openTab(options);
    try {
      assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
      assert.ok(await tab.evaluate(clickByText("[data-consent-root] button", "Necessary only")), "Die Cookie-Frage hat keinen Knopf „Necessary only“");
      await tab.settle();
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    } finally {
      await tab.close();
    }
  }

  stopTests(onComputer);
  resizeTests(onComputer);
  keyTests(onComputer);
  freeTests(onComputer);
});
