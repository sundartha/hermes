import assert from "node:assert/strict";
import { test } from "node:test";
import { describeHome, partAt } from "./halte-im-browser.js";
import { FAST_ANIMATIONS, whenScrollingRests } from "./neue-seite-im-browser.js";
import { DESKTOP_VERSION, inPage, sceneStops, scrollToSection } from "./startseite-im-browser.js";

const LAPTOP = Object.freeze({ width: 1440, height: 900 });
const OTHER_SCREENS = [{ width: 1920, height: 1080 }, { width: 1440, height: 1100 }];
const VERY_LOW_WINDOW = Object.freeze({ width: 1366, height: 420 });
const NARROW_WINDOW = Object.freeze({ width: 500, height: 900 });
const HALF_WINDOW = Object.freeze({ width: 740, height: 900 });
const WHEEL_TURN_PX = 100;
const MOST_TURNS = 60;
const ROUNDING_PX = 2;
const FREE_TURN_PX = 40;
const LAST_PART = "Schluss mit Fuß";
const PARTS_AFTER_STORY = ["Ablauf", "Schutz", "Tarife", "Fragen", "Wünsche", LAST_PART];

function whatIsInWindow() {
  const INSIDE_PX = 3;
  const nextScene = Math.min(...sceneStops().map((scene) => Math.abs(scene - scrollY)));
  return { place: scrollY, upper: partAt(INSIDE_PX), lower: partAt(innerHeight - INSIDE_PX), nextScene, end: document.documentElement.scrollHeight - innerHeight };
}

const FUNCTIONS = [partAt, whatIsInWindow, whenScrollingRests, sceneStops];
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
  const WAYS_DOWN = {
    "mit dem Mausrad": { size: { ...LAPTOP, ...FAST_ANIMATIONS }, goDown: (tab) => turnThroughPage(tab, WHEEL_TURN_PX) },
    "mit der Taste Ende": { size: LAPTOP, goDown: (tab) => tab.press("End") },
  };
  for (const [how, { size, goDown }] of Object.entries(WAYS_DOWN)) {
    test(`Wer ${how} ans Seitenende kommt und das Fenster halbiert, bleibt am Seitenende`, () =>
      onComputer(size, async (tab) => {
        await scrollToSection(tab, "fragen");
        await goDown(tab);
        await ask(tab, "whenScrollingRests()");
        await tab.resize(HALF_WINDOW);
        await ask(tab, "whenScrollingRests()");
        const { place, end } = await ask(tab, "whatIsInWindow()");
        assert.equal(Math.round(place), end);
      }));
  }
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

describeHome("Startseite am Desktop: Haltepunkte beim Scrollen", (onComputer) => {
  const onComputerFast = (size, check) => onComputer({ ...size, ...FAST_ANIMATIONS }, check);
  stopTests(onComputerFast);
  resizeTests(onComputer);
  freeTests(onComputerFast);
});
