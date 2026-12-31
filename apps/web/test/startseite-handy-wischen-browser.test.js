import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { callTools, CLOSE_PX, FINGER } from "./gespraech-im-browser.js";
import { HOME } from "./halte-im-browser.js";
import { FAST_ANIMATIONS, isShown, shownText, UNKNOWN_ADDRESS } from "./neue-seite-im-browser.js";
import { HALF, inScope, isCovered, scrollToSection } from "./startseite-im-browser.js";
import { reportLateLikeIphone } from "./verspaetete-scrollposition.js";
import { ask, assertOnePartFillsWindow, describeOnPhone, flick, flickWithoutWaiting, goTo, LONG_SWIPE_PX, PHONE, PHONE_VERSION, ROUNDING_PX, SHORT_SWIPE_PX, swipeAndLetGo } from "./wischen-im-browser.js";

const OTHER_PAGE = UNKNOWN_ADDRESS;
const ALL_SCRIPTS = /\.js$/;
const PHONE_MODULE = /\/desktop\.[^/]*\.js$/;
const PHONE_MODULE_RAN = `document.querySelector('${PHONE_VERSION}').hasAttribute("data-geladen")`;
const PAGE_IS_THERE = `location.pathname === "${HOME}" && document.readyState !== "loading" && Boolean(document.querySelector("footer"))`;
const EARLY_SWIPE_PX = 250;
const FLICK_PX = 200;
const FLICK_STEPS = 5;
const FLICK_FROM_EDGE_PX = 60;
const BUSY_TASK_MS = 100;
const BUSY_MS = 1500;
const FIRST_FLICKS = 3;
const INSIDE_START_PX = 150;
const KNOB_PULL_PX = 40;
const PART_OF_SCENE = 0.3;
const FRAME_WORK_MS = 50;
const LOWER_WINDOW = Object.freeze({ width: 390, height: 600 });
const TOO_SHORT_STEPS = 9;
const TOO_SHORT_STEP_PX = 5;
const TOO_SHORT_STEP_MS = 60;
const TOO_SHORT_SWIPES = Object.freeze([
  { arrived: "unten", started: "unten", ending: "touchEnd", leadsTo: "Ablauf" },
  { arrived: "unten", started: "oben", ending: "touchEnd", leadsTo: "Ablauf" },
  { arrived: "oben", started: "unten", ending: "touchEnd", leadsTo: "Startbildschirm" },
  { arrived: "oben", started: "oben", ending: "touchEnd", leadsTo: "Startbildschirm" },
  { arrived: "unten", started: "unten", ending: "touchCancel", leadsTo: "Ablauf" },
]);
const HOW_IT_ENDS = Object.freeze({ "touchEnd": "zu kurz wischt", "touchCancel": "vom Handy beim Wischen unterbrochen wird" });
const TURN_BACK_AFTER_MS = 30;
const FIRST_FLICK_PX = 80;
const FLICK_BACK_PX = -400;
const SKIP_BUTTON = `[...document.querySelectorAll('[data-geschichte="desktop"] button')].find((button) => button.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && button.getAttribute("aria-label") === "Skip this section")`;
const WORLD_PLACE = `getComputedStyle(document.querySelector('[data-geschichte="desktop"] [data-teil="welt"]')).transform`;
const WORLD_SETTLES_MS = 1500;
const FINGER_HOLDS_MS = 700;
const WORD_CLICKS = 2;
const CLOCK_PLACE = `(() => { const { left, top, width, height } = document.querySelector('[data-geschichte="desktop"] [data-teil="uhrzeit"]').getBoundingClientRect(); return { "x": left + width / 2, "y": top + height / 2 }; })()`;
const FINGER_TOUCHES_MS = 60;
const HELD_DEADLINE_MS = 15_000;
const HELD_POLL_MS = 25;
const PINNED_IN_STORY = `[...document.querySelectorAll('[data-geschichte="desktop"], [data-geschichte="desktop"] *')].filter((part) => ["sticky", "fixed"].includes(getComputedStyle(part).position)).map((part) => part.className)`;
const SOUND_BUTTON_ABOVE_EDGE = `(() => { const button = document.querySelector('[data-geschichte="desktop"] [data-teil="ton"]'); const { left, bottom, width, height } = button.getBoundingClientRect(); return { aboveEdge: Math.round(innerHeight - bottom), canBeTapped: document.elementFromPoint(left + width / 2, bottom - height / 2)?.closest("button") === button }; })()`;
const EARLY_PLACES = Object.freeze({ "auf dem Startbildschirm": "top", "bei den Tarifen": "preise" });

const phoneCall = callTools(`${PHONE_VERSION} [data-anker="top"]`);

async function openWithout(tab, scripts) {
  await tab.open(OTHER_PAGE);
  const held = tab.hold(scripts);
  await tab.cdp("Page.navigate", { url: new URL(HOME, await tab.evaluate("location.href")).href });
  await tab.until("Die Seite ist zu sehen, ihre Skripte fehlen noch", PAGE_IS_THERE);
  await tab.until("Das Modul der Startseite fehlt noch", `!${PHONE_MODULE_RAN}`);
  return held;
}

async function waitUntilHeld(held) {
  const end = Date.now() + HELD_DEADLINE_MS;
  while (held.count() === 0) {
    assert.ok(Date.now() < end, "Kein Skript wurde zurückgehalten, der Test misst nichts");
    await pause(HELD_POLL_MS);
  }
}

async function finishLoading(tab, held) {
  held.release();
  await tab.until("Das Modul der Startseite ist geladen", PHONE_MODULE_RAN);
  await tab.settle();
}

async function goToSection(tab, anchor) {
  await tab.evaluate(`document.querySelector('${PHONE_VERSION} [data-anker="${anchor}"]').scrollIntoView({ block: "start", behavior: "instant" })`);
  return ask(tab, "whenScrollingRests()");
}

function placeForFinger() {
  const reachable = (element) => isShown(element) && !isCovered(element, element.getBoundingClientRect());
  const area = (element) => element.offsetWidth * element.offsetHeight;
  const largest = (selector) => inScope(selector).filter(reachable).sort((one, other) => area(other) - area(one))[0];
  const element = largest("button, a[href], summary") ?? largest("h1, h2, h3, p");
  if (!element) throw new Error("Im Fenster ist nichts zu sehen, dessen Mitte ein Finger treffen kann");
  const { left, top, width, height } = element.getBoundingClientRect();
  window.recordedTap = null;
  addEventListener("click", (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    window.recordedTap = { hitsTouched: element.contains(event.target), touched: shownText(element), hit: shownText(event.target) };
  }, { capture: true, once: true });
  return { "x": left + width / HALF, "y": top + height / HALF };
}

async function tapOnce(tab) {
  const finger = await ask(tab, "placeForFinger()", [placeForFinger]);
  await tab.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [finger] });
  await pause(FINGER_TOUCHES_MS);
  await tab.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await tab.until("Das Tippen kommt als Klick an", "Boolean(window.recordedTap)");
  return tab.evaluate("window.recordedTap");
}

function keepBusy(taskMs, wholeMs) {
  const until = performance.now() + wholeMs;
  const tasks = new MessageChannel();
  window.phoneIsBusy = true;
  window.pageScrolled = false;
  addEventListener("scroll", () => { window.pageScrolled = true; }, { once: true });
  tasks.port1.onmessage = () => {
    const end = performance.now() + taskMs;
    while (performance.now() < end);
    window.phoneIsBusy = performance.now() < until;
    if (window.phoneIsBusy) tasks.port2.postMessage(null);
  };
  tasks.port2.postMessage(null);
}

async function flickWhileBusy(tab, distanceDown) {
  const touch = (type, touchPoints) => tab.cdp("Input.dispatchTouchEvent", { type, touchPoints });
  const start = { "x": PHONE.width / HALF, "y": PHONE.height - FLICK_FROM_EDGE_PX };
  await tab.evaluate(`(${keepBusy})(${BUSY_TASK_MS}, ${BUSY_MS})`);
  const sent = [touch("touchStart", [start])];
  for (let step = 1; step <= FLICK_STEPS; step += 1) {
    sent.push(touch("touchMove", [{ ...start, "y": start.y - (distanceDown * step) / FLICK_STEPS }]));
  }
  sent.push(touch("touchEnd", []));
  await Promise.all(sent);
  await tab.until("Das Handy ist nicht mehr beschäftigt", "window.phoneIsBusy === false");
  await ask(tab, "whenScrollingRests()");
}

function busyPhoneTests(onPhone) {
  test("Auch ein schneller Wisch endet auf genau einem Abschnitt, wenn das Handy gerade beschäftigt ist", async () => {
    for (let flick = 1; flick <= FIRST_FLICKS; flick += 1) {
      await onPhone(PHONE, async (tab) => {
        await scrollToSection(tab, "preise");
        await ask(tab, "whenScrollingRests()");
        await flickWhileBusy(tab, FLICK_PX);
        assert.ok(await tab.evaluate("window.pageScrolled"), "Der Wisch bewegt die Seite nicht, der Test misst nichts");
        await assertOnePartFillsWindow(tab, `Seite ${flick} von ${FIRST_FLICKS} frisch geladen und schnell gewischt, während das Handy beschäftigt ist`);
      });
    }
  });
}

function answerKnobTests(onPhone) {
  test("Wer mitten auf dem Startbildschirm neu lädt und den Annehmen-Knopf zieht, dem springt die Seite nicht unter dem Finger weg", () =>
    onPhone(PHONE, async (tab) => {
      await goTo(tab, INSIDE_START_PX);
      await tab.reload();
      const assertStays = async (when) => {
        const place = await ask(tab, "whenScrollingRests()");
        assert.ok(Math.abs(place - INSIDE_START_PX) <= ROUNDING_PX, `${when} steht die Seite bei ${Math.round(place)} px statt bei ${INSIDE_START_PX} px`);
      };
      await assertStays("Nach dem Neuladen");

      await phoneCall.ask(tab, "markPhone()");
      await phoneCall.waitUntilRinging(tab);
      const { phoneWidth } = await phoneCall.ask(tab, "knobAtRest()");
      const pull = await phoneCall.pullKnob(tab, FINGER, KNOB_PULL_PX / phoneWidth);
      const followed = (await phoneCall.ask(tab, "placeOfKnob()")).left - pull.start.left;
      assert.ok(Math.abs(followed - KNOB_PULL_PX) <= CLOSE_PX, `Der Finger zieht ${KNOB_PULL_PX} px weit, der Knopf folgt ${Math.round(followed)} px, der Test misst nichts`);
      await assertStays("Vor dem Loslassen des Knopfs");
      await pull.release();
      await assertStays("Nach dem Loslassen des Knopfs");
    }));
}

async function skipStory(tab) {
  await tab.until("Der Knopf „Überspringen“ ist zu sehen", `Boolean(${SKIP_BUTTON})`);
  await tab.settle();
  await tab.evaluate(`${SKIP_BUTTON}.click()`);
  await ask(tab, "whenScrollingRests()");
}

function skipTests(onPhone) {
  test("Nach dem Neuladen mitten in der Geschichte führt „Überspringen“ genau auf den nächsten Abschnitt", () =>
    onPhone(PHONE, async (tab) => {
      const { first, last } = await ask(tab, "storyRange()");
      await goTo(tab, Math.round((first + last) / HALF));
      await tab.reload();
      await skipStory(tab);
      assert.equal(await assertOnePartFillsWindow(tab, "Nach „Überspringen“"), "Ablauf");
      const place = await tab.evaluate("scrollY");
      await scrollToSection(tab, "loslegen");
      const right = await ask(tab, "whenScrollingRests()");
      assert.ok(Math.abs(place - right) <= ROUNDING_PX, `„Überspringen“ endet ${Math.round(right - place)} px über dem Anfang des nächsten Abschnitts`);
    }));
}

function slowDownEveryFrame(workMs) {
  const work = () => {
    const end = performance.now() + workMs;
    while (performance.now() < end);
    requestAnimationFrame(work);
  };
  requestAnimationFrame(work);
}

const drawSlowly = (tab) => tab.evaluate(`(${slowDownEveryFrame})(${FRAME_WORK_MS})`);

const settlesOn = (tab, scene) => tab.until("Die Seite rückt von selbst auf die Szene zurück", `Math.abs(scrollY - ${scene}) <= ${ROUNDING_PX}`);

async function assertSkipLeadsTo(tab, part) {
  await skipStory(tab);
  assert.equal(await assertOnePartFillsWindow(tab, "Nach „Überspringen“"), part);
}

function skipAfterSettlingTests(onPhone) {
  test("Rückt die Seite von selbst auf die Szene zurück, führt „Überspringen“ trotzdem weiter zum nächsten Abschnitt", () =>
    onPhone(PHONE, async (tab) => {
      const [, , scene, next] = await ask(tab, "sceneStops()");
      await drawSlowly(tab);
      await goTo(tab, Math.round(scene + PART_OF_SCENE * (next - scene)));
      await settlesOn(tab, scene);
      await assertSkipLeadsTo(tab, "Ablauf");
    }));

  test("Wer selbst nach oben scrollt, den führt „Überspringen“ zum Startbildschirm, auch wenn die Seite von selbst auf die Szene vorrückt", () =>
    onPhone(PHONE, async (tab) => {
      const [, previous, scene, next] = await ask(tab, "sceneStops()");
      await drawSlowly(tab);
      await goTo(tab, next);
      await goTo(tab, Math.round(scene - PART_OF_SCENE * (scene - previous)));
      await settlesOn(tab, scene);
      await assertSkipLeadsTo(tab, "Startbildschirm");
    }));

  test("Wird das Fenster niedriger, etwa weil die Browserleiste erscheint, führt „Überspringen“ weiter zum nächsten Abschnitt", () =>
    onPhone(PHONE, async (tab) => {
      const [, previous, scene] = await ask(tab, "sceneStops()");
      await goTo(tab, previous);
      assert.equal(Math.round(await swipeAndLetGo(tab, SHORT_SWIPE_PX)), scene, "Der Wisch endet nicht auf der nächsten Szene, der Test misst nichts");
      await tab.resize(LOWER_WINDOW);
      await assertSkipLeadsTo(tab, "Ablauf");
    }));
}

async function swipeTooShort(tab, { started, ending }) {
  const touch = (type, touchPoints) => tab.cdp("Input.dispatchTouchEvent", { type, touchPoints });
  await pause(WORLD_SETTLES_MS);
  const before = await tab.evaluate(WORLD_PLACE);
  const stepPx = started === "unten" ? TOO_SHORT_STEP_PX : -TOO_SHORT_STEP_PX;
  const start = { "x": PHONE.width / HALF, "y": PHONE.height / HALF };
  await touch("touchStart", [start]);
  for (let step = 1; step <= TOO_SHORT_STEPS; step += 1) {
    await touch("touchMove", [{ ...start, "y": start.y - step * stepPx }]);
    await pause(TOO_SHORT_STEP_MS);
  }
  assert.notEqual(await tab.evaluate(WORLD_PLACE), before, "Der kurze Wisch bewegt die Szene nicht, der Test misst nichts");
  await touch(ending, []);
  return ask(tab, "whenScrollingRests()");
}

function skipAfterSwipeTests(onPhone) {
  for (const { arrived, started, ending, leadsTo } of TOO_SHORT_SWIPES) {
    test(`Wer nach ${arrived} zu einer Szene gewischt ist und dort nach ${started} ${HOW_IT_ENDS[ending]}, den führt „Überspringen“ zum Abschnitt „${leadsTo}“`, () =>
      onPhone(PHONE, async (tab) => {
        const [, previous, scene, next] = await ask(tab, "sceneStops()");
        const [from, distance] = { "unten": [previous, SHORT_SWIPE_PX], "oben": [next, -SHORT_SWIPE_PX] }[arrived];
        await goTo(tab, from);
        assert.equal(Math.round(await swipeAndLetGo(tab, distance)), scene, "Der Wisch endet nicht auf der Szene, der Test misst nichts");
        assert.equal(Math.round(await swipeTooShort(tab, { started, ending })), scene, "Nach dem kurzen Wisch steht die Seite nicht wieder auf derselben Szene");
        await assertSkipLeadsTo(tab, leadsTo);
      }));
  }

  test("Wer nach unten wischt und noch während der Fahrt zurück nach oben, den führt „Überspringen“ zum Startbildschirm", () =>
    onPhone(PHONE, async (tab) => {
      const [, , scene] = await ask(tab, "sceneStops()");
      await goTo(tab, scene);
      await flickWithoutWaiting(tab, FIRST_FLICK_PX);
      await pause(TURN_BACK_AFTER_MS);
      assert.equal(Math.round(await flick(tab, FLICK_BACK_PX)), scene, "Nach dem Zurückwischen steht die Seite nicht wieder auf der Ausgangsszene");
      await assertSkipLeadsTo(tab, "Startbildschirm");
    }));
}

function slowNetworkTests(onPhone) {
  for (const [where, anchor] of Object.entries(EARLY_PLACES)) {
    test(`Wer ${where} wischt, bevor die Skripte geladen sind, und danach tippt, trifft, worauf der Finger liegt, und die Seite springt nicht weg`, () =>
      onPhone(PHONE, async (tab) => {
        const held = await openWithout(tab, ALL_SCRIPTS);
        await waitUntilHeld(held);
        await goToSection(tab, anchor);
        const place = await swipeAndLetGo(tab, EARLY_SWIPE_PX);
        await finishLoading(tab, held);
        assert.ok(Math.abs((await ask(tab, "whenScrollingRests()")) - place) <= ROUNDING_PX, "Die Seite springt von selbst weg, sobald ihre Skripte geladen sind");
        const { hitsTouched, touched, hit } = await tapOnce(tab);
        const moved = Math.round((await ask(tab, "whenScrollingRests()")) - place);
        assert.ok(Math.abs(moved) <= ROUNDING_PX, `Beim Tippen springt die Seite um ${moved} px`);
        assert.ok(hitsTouched, `Der Finger liegt auf „${touched}“, der Klick trifft aber „${hit}“`);
        await swipeAndLetGo(tab, EARLY_SWIPE_PX);
        await assertOnePartFillsWindow(tab, "Nach dem Tippen weitergewischt");
      }));

    test(`Schon der erste Wisch ${where} endet auf genau einem Abschnitt, auch wenn das Modul der Startseite noch lädt`, () =>
      onPhone(PHONE, async (tab) => {
        const held = await openWithout(tab, PHONE_MODULE);
        await waitUntilHeld(held);
        await goToSection(tab, anchor);
        await swipeAndLetGo(tab, EARLY_SWIPE_PX);
        await assertOnePartFillsWindow(tab, "Vor dem Laden des Moduls der Startseite gewischt");
        await finishLoading(tab, held);
        await ask(tab, "whenScrollingRests()");
        await assertOnePartFillsWindow(tab, "Nach dem Laden des Moduls der Startseite");
      }));
  }
}

function storyTests(onPhone) {
  test("In der Geschichte führt jeder Wisch genau eine Szene weiter, kurz oder lang, vor und zurück", () =>
    onPhone(PHONE, async (tab) => {
      const scenes = await ask(tab, "sceneStops()");
      for (const distance of [SHORT_SWIPE_PX, LONG_SWIPE_PX]) {
        const places = [await goTo(tab, scenes[0])];
        for (let step = 1; step < scenes.length; step += 1) places.push(await swipeAndLetGo(tab, distance));
        for (let step = 1; step < scenes.length; step += 1) places.push(await swipeAndLetGo(tab, -distance));
        assert.deepEqual(places.map(Math.round), [...scenes, ...scenes.slice(0, -1).toReversed()], `Jeweils ${distance} px gewischt`);
      }
    }));
}

function lateScrollPositionTests(onPhone) {
  test("Meldet das Handy seine Scroll-Position verspätet wie Safari auf dem iPhone, führt jeder kurze Wisch trotzdem genau einen Halt weiter und zurück", () =>
    onPhone(PHONE, async (tab) => {
      const scenes = await ask(tab, "sceneStops()");
      const stops = [0, ...scenes];
      await reportLateLikeIphone(tab);
      await tab.reload();
      const places = [];
      for (let step = 1; step < stops.length; step += 1) places.push(await flick(tab, SHORT_SWIPE_PX));
      for (let step = 1; step < stops.length; step += 1) places.push(await flick(tab, -SHORT_SWIPE_PX));
      assert.deepEqual(places.map(Math.round), [...scenes, ...stops.slice(0, -1).toReversed()]);
    }));
}

function restingFingerTests(onPhone) {
  test("Hält der Finger mitten im Wisch still, bleibt die Szene unter ihm stehen, erst nach dem Loslassen geht es zur nächsten", () =>
    onPhone(PHONE, async (tab) => {
      const [, scene, next] = await ask(tab, "sceneStops()");
      await goTo(tab, scene);
      const worldPlace = () => tab.evaluate(WORLD_PLACE);
      let underFinger = null;
      await tab.swipe(-LONG_SWIPE_PX, {
        beforeLettingGo: async () => {
          await pause(WORLD_SETTLES_MS);
          underFinger = await worldPlace();
          await pause(FINGER_HOLDS_MS);
          assert.equal(await worldPlace(), underFinger, "Die Szene fährt unter dem ruhenden Finger weiter");
        },
      });
      assert.equal(Math.round(await ask(tab, "whenScrollingRests()")), next);
    }));
}

function pinnedPartsTests(onPhone) {
  test("In der Geschichte heftet am Handy nichts per sticky oder fixed am Fenster, denn Safari legt sonst einen einfarbigen Streifen hinter seine Leiste", () =>
    onPhone(PHONE, async (tab) => {
      assert.deepEqual(await tab.evaluate(PINNED_IN_STORY), []);
    }));

  test("„Mit Ton“ steht in jeder Szene an derselben Stelle über dem unteren Rand und lässt sich antippen, vor und zurück", () =>
    onPhone(PHONE, async (tab) => {
      const [, firstScene, ...others] = (await ask(tab, "sceneStops()")).slice(0, -1);
      await goTo(tab, firstScene);
      const first = await tab.evaluate(SOUND_BUTTON_ABOVE_EDGE);
      const later = [];
      for (const distance of [...others.map(() => SHORT_SWIPE_PX), ...others.map(() => -SHORT_SWIPE_PX)]) {
        await swipeAndLetGo(tab, distance);
        later.push(await tab.evaluate(SOUND_BUTTON_ABOVE_EDGE));
      }
      assert.equal(first.canBeTapped, true, "In der ersten Szene liegt etwas über der Taste oder sie ist nicht im Fenster");
      assert.deepEqual(later, later.map(() => first));
    }));
}

function textSelectionTests(onPhone) {
  test("Die Uhrzeit einer Szene lässt sich nicht markieren, sonst hält ein ruhender Finger das Wischen auf", () =>
    onPhone(PHONE, async (tab) => {
      const [, scene] = await ask(tab, "sceneStops()");
      await goTo(tab, scene);
      const clock = await tab.evaluate(CLOCK_PLACE);
      for (const clickCount of [1, WORD_CLICKS]) {
        await tab.cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...clock, button: "left", clickCount });
        await tab.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...clock, button: "left", clickCount });
      }
      assert.equal(await tab.evaluate("getSelection().toString()"), "");
    }));
}

const withFastAnimations = (tests) => (onPhone) => tests((size, check) => onPhone({ ...size, ...FAST_ANIMATIONS }, check));

describeOnPhone("Startseite auf dem Handy: Wischen in der Geschichte und beim Laden", [
  lateScrollPositionTests, restingFingerTests, skipAfterSettlingTests, skipAfterSwipeTests,
  ...[storyTests, pinnedPartsTests, textSelectionTests, slowNetworkTests, busyPhoneTests, answerKnobTests, skipTests].map(withFastAnimations),
]);
