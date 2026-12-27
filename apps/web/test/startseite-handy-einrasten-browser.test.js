import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { callTools, CLOSE_PX, FINGER } from "./gespraech-im-browser.js";
import { clickByText, findChrome, isShown, serveSite, shownText, startBrowser, whenScrollingRests, UNKNOWN_ADDRESS } from "./neue-seite-im-browser.js";
import { HALF, inPage, inScope, isCovered, isInWindow, scrollToSection } from "./startseite-im-browser.js";

const HOME = "/";
const OTHER_PAGE = UNKNOWN_ADDRESS;
const HTTP_OK = 200;
const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const PHONE = Object.freeze({ width: 390, height: 664 });
const TINY_PHONE = Object.freeze({ width: 320, height: 454 });
const TURNED_PHONE = Object.freeze({ width: 844, height: 390 });
const NARROW_COMPUTER_WINDOW = Object.freeze({ width: 500, height: 800 });
const TOUCH_SCREEN = `matchMedia("(pointer: coarse)").matches`;

const SHORT_SWIPE_PX = 150;
const LONG_SWIPE_PX = 500;
const TINY_PHONE_SWIPE_PX = 420;
const SWIPE_TOLERANCE_PX = 40;
const ROUNDING_PX = 1;
const WHEEL_TURN_PX = 100;
const WHEEL_TURNS = 6;
const MOST_SWIPES_TO_END = 60;
const PLACES_IN_STORY = 4;
const PHONE_VERSION = '[data-fassung="handy"]';
const ALL_SCRIPTS = /\.js$/;
const PHONE_MODULE = /\/handy\.[^/]*\.js$/;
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
const SKIP_BUTTON = `[...document.querySelectorAll('[data-geschichte="handy"] button')].find((button) => button.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && button.innerText.trim() === "Skip")`;
const FINGER_TOUCHES_MS = 60;
const HELD_DEADLINE_MS = 15_000;
const HELD_POLL_MS = 25;
const EARLY_PLACES = Object.freeze({ "auf dem Startbildschirm": "top", "bei den Tarifen": "preise" });
const LEGAL_AND_LANGUAGE = ["Cancel contracts here", "Withdraw from contract", "DE", "EN"];

function partAt(top) {
  const PARTS = {
    Startbildschirm: 'header, [data-fassung="handy"] [data-anker="top"]',
    Geschichte: '[data-geschichte="handy"]',
    Schutz: "#schutz",
    Tarife: "#preise",
    Ablauf: "#loslegen",
    Fragen: "#fragen",
    "Schluss mit Fuß": '[data-fassung="handy"] > :last-child, footer',
  };
  const hit = document.elementFromPoint(innerWidth / HALF, top);
  return Object.keys(PARTS).find((name) => hit?.closest(PARTS[name])) ?? `dazwischen (${hit?.cloneNode().outerHTML})`;
}

function partsAtEdges() {
  return { upper: partAt(0), lower: partAt(innerHeight - 1) };
}

function storyRange() {
  const { top, bottom } = document.querySelector('[data-geschichte="handy"]').getBoundingClientRect();
  return { first: scrollY + top, last: scrollY + bottom - innerHeight };
}

function endOfPage() {
  return document.documentElement.scrollHeight - innerHeight;
}

function notFullySeenInFooter(labels) {
  const controls = [...document.querySelectorAll("footer a, footer button")];
  return labels.filter((label) => {
    const control = controls.find((candidate) => isShown(candidate) && shownText(candidate) === label);
    return !control || !isInWindow(control) || isCovered(control, control.getBoundingClientRect());
  });
}

const phoneCall = callTools(`${PHONE_VERSION} [data-anker="top"]`);

const FUNCTIONS = [partAt, partsAtEdges, whenScrollingRests, storyRange, endOfPage, notFullySeenInFooter, isInWindow, placeForFinger];

function ask(tab, call) {
  return tab.evaluate(inPage(call, { scope: PHONE_VERSION, functions: FUNCTIONS }));
}

async function swipeAndLetGo(tab, distanceDown) {
  await tab.swipe(-distanceDown);
  return ask(tab, "whenScrollingRests()");
}

async function assertFollowsFinger(tab, distanceDown, where) {
  const before = await ask(tab, "whenScrollingRests()");
  let moved = 0;
  await tab.swipe(-distanceDown, {
    beforeLettingGo: async () => {
      moved = (await tab.evaluate("scrollY")) - before;
    },
  });
  await ask(tab, "whenScrollingRests()");
  assert.ok(Math.abs(moved - distanceDown) <= SWIPE_TOLERANCE_PX, `${where}: Die Seite folgt dem Finger nicht, sie ist vor dem Loslassen ${Math.round(moved)} px weiter`);
}

async function goTo(tab, place) {
  await tab.evaluate(`scrollTo({ top: ${place}, behavior: "instant" })`);
  return ask(tab, "whenScrollingRests()");
}

async function assertOnePartFillsWindow(tab, when) {
  const { upper, lower } = await ask(tab, "partsAtEdges()");
  assert.equal(lower, upper, `${when}: Die Seite bleibt zwischen zwei Abschnitten stehen, oben ist „${upper}“ und unten „${lower}“ zu sehen`);
  assert.doesNotMatch(upper, /^dazwischen/, `${when}: Am Fensterrand ist kein Abschnitt zu sehen`);
  return upper;
}

async function assertMovesFreely(tab, distance, where) {
  const before = await ask(tab, "whenScrollingRests()");
  const moved = (await swipeAndLetGo(tab, distance)) - before;
  assert.ok(Math.abs(moved - distance) <= SWIPE_TOLERANCE_PX, `${where} ${distance} px gewischt, die Seite steht danach aber ${Math.round(moved)} px weiter`);
}

async function turnWheelAndRest(tab, distanceDown) {
  await tab.turnWheel(-distanceDown);
  return ask(tab, "whenScrollingRests()");
}

async function swipeTinyPhoneToEnd(tab) {
  let place = await ask(tab, "whenScrollingRests()");
  for (let swipes = 0; swipes < MOST_SWIPES_TO_END; swipes += 1) {
    const next = await swipeAndLetGo(tab, TINY_PHONE_SWIPE_PX);
    if (next <= place) return next;
    place = next;
  }
  throw new Error(`Nach ${MOST_SWIPES_TO_END} Mal Wischen ist das Seitenende nicht erreicht`);
}

async function openWithout(tab, scripts) {
  await tab.open(OTHER_PAGE);
  const held = tab.hold(scripts);
  await tab.cdp("Page.navigate", { url: new URL(HOME, await tab.evaluate("location.href")).href });
  await tab.until("Die Seite ist zu sehen, ihre Skripte fehlen noch", PAGE_IS_THERE);
  await tab.until("Das Handy-Modul fehlt noch", `!${PHONE_MODULE_RAN}`);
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
  await tab.until("Das Handy-Modul ist geladen", PHONE_MODULE_RAN);
  await tab.settle();
}

async function goToSection(tab, anchor) {
  await tab.evaluate(`document.querySelector('${PHONE_VERSION} [data-anker="${anchor}"]').scrollIntoView({ block: "start", behavior: "instant" })`);
  return ask(tab, "whenScrollingRests()");
}

function placeForFinger() {
  const fullyShown = (element) => {
    const box = element.getBoundingClientRect();
    return isShown(element) && isInWindow(element) && !isCovered(element, box);
  };
  const area = (element) => element.offsetWidth * element.offsetHeight;
  const largest = (selector) => inScope(selector).filter(fullyShown).sort((one, other) => area(other) - area(one))[0];
  const element = largest("button, a[href], summary") ?? largest("h1, h2, h3, p");
  if (!element) throw new Error("Im Fenster ist nichts ganz zu sehen, worauf man tippen kann");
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
  const finger = await ask(tab, "placeForFinger()");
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
      assert.equal(await assertOnePartFillsWindow(tab, "Nach „Überspringen“"), "Schutz");
      const place = await tab.evaluate("scrollY");
      await scrollToSection(tab, "schutz");
      const right = await ask(tab, "whenScrollingRests()");
      assert.ok(Math.abs(place - right) <= ROUNDING_PX, `„Überspringen“ endet ${Math.round(right - place)} px über dem Anfang des nächsten Abschnitts`);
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

    test(`Schon der erste Wisch ${where} endet auf genau einem Abschnitt, auch wenn das Handy-Modul noch lädt`, () =>
      onPhone(PHONE, async (tab) => {
        const held = await openWithout(tab, PHONE_MODULE);
        await waitUntilHeld(held);
        await goToSection(tab, anchor);
        await swipeAndLetGo(tab, EARLY_SWIPE_PX);
        await assertOnePartFillsWindow(tab, "Vor dem Laden des Handy-Moduls gewischt");
        await finishLoading(tab, held);
        await ask(tab, "whenScrollingRests()");
        await assertOnePartFillsWindow(tab, "Nach dem Laden des Handy-Moduls");
      }));
  }
}

function sectionTests(onPhone) {
  test("Wischt man ein Stück und lässt los, füllt danach genau ein Abschnitt das Fenster, nach kurzem und langem Wischen, vor und zurück", () =>
    onPhone(PHONE, async (tab) => {
      for (const id of ["schutz", "preise", "loslegen", "fragen"]) {
        for (const distance of [SHORT_SWIPE_PX, LONG_SWIPE_PX, -SHORT_SWIPE_PX, -LONG_SWIPE_PX]) {
          const where = `Von #${id} aus ${Math.abs(distance)} px nach ${distance > 0 ? "unten" : "oben"} gewischt`;
          await scrollToSection(tab, id);
          await assertFollowsFinger(tab, distance, where);
          await assertOnePartFillsWindow(tab, where);
        }
      }
    }));

  test("Auch auf dem Startbildschirm rastet die Seite ein: Ein langer Wisch führt in die Geschichte", () =>
    onPhone(PHONE, async (tab) => {
      assert.equal(await assertOnePartFillsWindow(tab, "Nach dem Öffnen"), "Startbildschirm");
      await swipeAndLetGo(tab, SHORT_SWIPE_PX);
      await assertOnePartFillsWindow(tab, "Kurz gewischt");
      await goTo(tab, 0);
      await swipeAndLetGo(tab, LONG_SWIPE_PX);
      assert.equal(await assertOnePartFillsWindow(tab, "Lang gewischt"), "Geschichte");
    }));

  test("Wer vom Schutz zurückwischt, landet am Ende der Geschichte und nicht an ihrem Anfang", () =>
    onPhone(PHONE, async (tab) => {
      await scrollToSection(tab, "schutz");
      const place = await swipeAndLetGo(tab, -LONG_SWIPE_PX);
      assert.equal(await assertOnePartFillsWindow(tab, "Zurückgewischt"), "Geschichte");
      const { last } = await ask(tab, "storyRange()");
      assert.ok(place > last - PHONE.height, `Die Seite steht ${Math.round(last - place)} px vor dem Ende der Geschichte`);
    }));
}

function freeScrollingTests(onPhone) {
  test("In der Geschichte bleibt man an jeder Stelle stehen, an der man loslässt", () =>
    onPhone(PHONE, async (tab) => {
      const { first, last } = await ask(tab, "storyRange()");
      assert.ok(last - first > PHONE.height, "Die Geschichte ist kürzer als zwei Fenster, der Test misst nichts");
      const places = { "Kurz nach dem Anfang der Geschichte": first + PHONE.height / HALF, "Kurz vor dem Ende der Geschichte": last - PHONE.height / HALF };
      for (let part = 1; part <= PLACES_IN_STORY; part += 1) {
        places[`Nach ${part} von ${PLACES_IN_STORY + 1} Teilen der Geschichte`] = first + ((last - first) * part) / (PLACES_IN_STORY + 1);
      }
      for (const [where, place] of Object.entries(places)) {
        for (const distance of [SHORT_SWIPE_PX, -SHORT_SWIPE_PX]) {
          await goTo(tab, Math.round(place));
          await assertMovesFreely(tab, distance, where);
        }
      }
    }));

  test("320×454: Wer ganz nach unten wischt, bleibt dort, und Kündigen, Widerrufen und die Sprachknöpfe sind ganz zu sehen", () =>
    onPhone(TINY_PHONE, async (tab) => {
      await scrollToSection(tab, "fragen");
      const place = await swipeTinyPhoneToEnd(tab);
      const end = await ask(tab, "endOfPage()");
      assert.ok(Math.abs(end - place) <= ROUNDING_PX, `Die Seite bleibt ${Math.round(end - place)} px vor ihrem Ende stehen`);
      assert.deepEqual(await ask(tab, `notFullySeenInFooter(${JSON.stringify(LEGAL_AND_LANGUAGE)})`), [], "Am Seitenende nicht ganz zu sehen");
    }));

  test("In einem breiten Fenster (quer gehaltenes Handy, Desktop-Fassung) scrollt man überall frei", () =>
    onPhone(TURNED_PHONE, async (tab) => {
      await scrollToSection(tab, "preise");
      await assertMovesFreely(tab, SHORT_SWIPE_PX, "Von den Tarifen aus");
    }));
}

function mouseTests(onComputer) {
  test("In einem schmalen Fenster am Computer bleibt die Seite nach jeder Drehung am Mausrad dort stehen, wohin man gedreht hat", () =>
    onComputer(NARROW_COMPUTER_WINDOW, async (tab) => {
      const jumpedBack = [];
      for (const id of ["schutz", "preise", "loslegen", "fragen"]) {
        for (const distance of [WHEEL_TURN_PX, -WHEEL_TURN_PX]) {
          await scrollToSection(tab, id);
          const before = await ask(tab, "whenScrollingRests()");
          const moved = (await turnWheelAndRest(tab, distance)) - before;
          if (Math.abs(moved - distance) > ROUNDING_PX) jumpedBack.push(`von #${id} aus ${distance} px gedreht, die Seite steht ${Math.round(moved)} px weiter`);
        }
      }
      assert.deepEqual(jumpedBack, [], "Die Seite springt nach dem Drehen am Mausrad weg");
    }));

  test("In einem schmalen Fenster am Computer kommt man mit dem Mausrad vom Startbildschirm Drehung für Drehung weiter", () =>
    onComputer(NARROW_COMPUTER_WINDOW, async (tab) => {
      const places = [];
      const expected = [];
      for (let turn = 1; turn <= WHEEL_TURNS; turn += 1) {
        places.push(Math.round(await turnWheelAndRest(tab, WHEEL_TURN_PX)));
        expected.push(turn * WHEEL_TURN_PX);
      }
      assert.deepEqual(places, expected, `Nach je ${WHEEL_TURN_PX} px am Mausrad steht die Seite nicht dort, wohin man gedreht hat`);
    }));
}

describe("Startseite auf dem Handy: Einrasten der Abschnitte", { skip: SKIP }, () => {
  let site;
  let server;
  let browser;

  before(async () => {
    site = buildSite("startseite-handy-einrasten-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: "https://app.sundartha.com" } });
    server = await serveSite(site.distDir);
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  async function inTab(options, check) {
    const tab = await browser.openTab(options);
    try {
      assert.equal(await tab.open(HOME), HTTP_OK, `Die gebaute Website hat keine Seite ${HOME}`);
      assert.equal(await tab.evaluate(TOUCH_SCREEN), Boolean(options.touch), "Der Browser stellt das falsche Gerät nach (true = Touchscreen, false = Computer), der Test misst nichts");
      assert.ok(await tab.evaluate(clickByText('[role="dialog"] button', "Necessary only")), "Die Cookie-Karte hat keinen Knopf „Necessary only“");
      await tab.settle();
      await check(tab);
      assert.deepEqual(tab.scriptErrors, [], "Ein Skript bricht ab");
    } finally {
      await tab.close();
    }
  }

  const onPhone = (size, check) => inTab({ ...size, touch: true }, check);

  sectionTests(onPhone);
  freeScrollingTests(onPhone);
  slowNetworkTests(onPhone);
  busyPhoneTests(onPhone);
  answerKnobTests(onPhone);
  skipTests(onPhone);
  mouseTests(inTab);
});
