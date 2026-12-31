import assert from "node:assert/strict";
import { test } from "node:test";
import { isShown, shownText } from "./neue-seite-im-browser.js";
import { isCovered, isInWindow, scrollToSection } from "./startseite-im-browser.js";
import { ask, assertOnePartFillsWindow, describeOnPhone, flick, goTo, LONG_SWIPE_PX, PHONE, ROUNDING_PX, SHORT_SWIPE_PX, swipeAndLetGo, swipeStartingSideways, swipeWithEveryMoveReported } from "./wischen-im-browser.js";

const TINY_PHONE = Object.freeze({ width: 320, height: 454 });
const TOO_LOW_FOR_THE_LAST_PART = Object.freeze({ width: 320, height: 340 });
const SMALL_PHONE = Object.freeze({ width: 375, height: 553 });
const TURNED_PHONE = Object.freeze({ width: 844, height: 390 });
const GENTLE_SWIPE_PX = 90;
const SWIPE_TOLERANCE_PX = 40;
const FLICK_PX = 200;
const SLANTED_START_PX = 3;
const SIDEWAYS_START_PX = 40;
const LEAST_SHARE_OF_FINGER = 0.4;
const MOST_SWIPES_TO_END = 60;
const LEGAL_AND_LANGUAGE = ["Cancel contracts here", "Withdraw from contract", "DE", "EN"];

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

async function assertFollowsFinger(tab, distanceDown, where) {
  const before = await ask(tab, "whenScrollingRests()");
  let moved = 0;
  await tab.swipe(-distanceDown, {
    beforeLettingGo: async () => {
      moved = (await tab.evaluate("scrollY")) - before;
    },
  });
  await ask(tab, "whenScrollingRests()");
  const share = moved / distanceDown;
  assert.ok(share >= LEAST_SHARE_OF_FINGER, `${where}: Die Seite geht vor dem Loslassen nur ${Math.round(moved)} px mit, erwartet sind mindestens ${LEAST_SHARE_OF_FINGER * Math.abs(distanceDown)} px in Richtung des Fingers`);
  assert.ok(Math.abs(moved) <= Math.abs(distanceDown) + ROUNDING_PX, `${where}: Die Seite läuft dem Finger mit ${Math.round(moved)} px voraus`);
}

async function assertMovesFreely(tab, distance, where) {
  const before = await ask(tab, "whenScrollingRests()");
  const moved = (await swipeAndLetGo(tab, distance)) - before;
  assert.ok(Math.abs(moved - distance) <= SWIPE_TOLERANCE_PX, `${where} ${distance} px gewischt, die Seite steht danach aber ${Math.round(moved)} px weiter`);
}

async function swipeToEnd(tab, distanceDown) {
  let place = await ask(tab, "whenScrollingRests()");
  for (let swipes = 0; swipes < MOST_SWIPES_TO_END; swipes += 1) {
    const next = await swipeAndLetGo(tab, distanceDown);
    if (next <= place) return next;
    place = next;
  }
  throw new Error(`Nach ${MOST_SWIPES_TO_END} Mal Wischen ist das Seitenende nicht erreicht`);
}

function sectionTests(onPhone) {
  test("Wischt man ein Stück und lässt los, füllt danach genau ein Abschnitt das Fenster, nach kurzem und langem Wischen, vor und zurück", () =>
    onPhone(PHONE, async (tab) => {
      for (const id of ["loslegen", "schutz", "preise", "fragen", "wuensche"]) {
        for (const distance of [SHORT_SWIPE_PX, LONG_SWIPE_PX, -SHORT_SWIPE_PX, -LONG_SWIPE_PX]) {
          const where = `Von #${id} aus ${Math.abs(distance)} px nach ${distance > 0 ? "unten" : "oben"} gewischt`;
          await scrollToSection(tab, id);
          await assertFollowsFinger(tab, distance, where);
          await assertOnePartFillsWindow(tab, where);
        }
      }
    }));

  for (const sideways of [SLANTED_START_PX, SIDEWAYS_START_PX]) {
    test(`Beginnt ein Wisch nach oben ${sideways} px seitlich, führt er wie ein gerader Wisch genau einen Abschnitt weiter`, () =>
      onPhone(PHONE, async (tab) => {
        await scrollToSection(tab, "schutz");
        await swipeWithEveryMoveReported(tab, SHORT_SWIPE_PX, sideways);
        assert.equal(await assertOnePartFillsWindow(tab, `Wisch, der ${sideways} px seitlich beginnt`), "Tarife");
      }));
  }

  test("Wischt man nach geraden Wischen erst deutlich zur Seite und dann nach oben, führt auch das genau einen Abschnitt weiter", () =>
    onPhone(PHONE, async (tab) => {
      await scrollToSection(tab, "loslegen");
      await swipeAndLetGo(tab, SHORT_SWIPE_PX);
      assert.equal(await assertOnePartFillsWindow(tab, "Gerade gewischt"), "Schutz");
      await swipeStartingSideways(tab, SHORT_SWIPE_PX, SIDEWAYS_START_PX);
      assert.equal(await assertOnePartFillsWindow(tab, "Erst 40 px zur Seite, dann nach oben gewischt"), "Tarife");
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

  test("Wer vom Ablauf zurückwischt, landet am Ende der Geschichte und nicht an ihrem Anfang", () =>
    onPhone(PHONE, async (tab) => {
      await scrollToSection(tab, "loslegen");
      const place = await swipeAndLetGo(tab, -LONG_SWIPE_PX);
      assert.equal(await assertOnePartFillsWindow(tab, "Zurückgewischt"), "Geschichte");
      const { last } = await ask(tab, "storyRange()");
      assert.ok(place > last - PHONE.height, `Die Seite steht ${Math.round(last - place)} px vor dem Ende der Geschichte`);
    }));
}

function endAndFreeTests(onPhone) {
  for (const size of [TINY_PHONE, SMALL_PHONE, TURNED_PHONE]) {
    test(`${size.width}×${size.height}: Wer mit kurzen Wischen ganz nach unten geht, bleibt dort, und Kündigen, Widerrufen und die Sprachknöpfe sind ganz zu sehen`, () =>
      onPhone(size, async (tab) => {
        await scrollToSection(tab, "fragen");
        const place = await swipeToEnd(tab, GENTLE_SWIPE_PX);
        const end = await ask(tab, "endOfPage()", [endOfPage]);
        assert.ok(Math.abs(end - place) <= ROUNDING_PX, `Die Seite bleibt ${Math.round(end - place)} px vor ihrem Ende stehen`);
        assert.deepEqual(await ask(tab, `notFullySeenInFooter(${JSON.stringify(LEGAL_AND_LANGUAGE)})`, [notFullySeenInFooter, isInWindow]), [], "Am Seitenende nicht ganz zu sehen");
      }));
  }

  test("Passt der letzte Abschnitt nicht ganz ins Fenster, führt ein flotter Wisch vom Seitenende nach oben an seinen Anfang und nicht gleich zu den Wünschen", () =>
    onPhone(TOO_LOW_FOR_THE_LAST_PART, async (tab) => {
      const end = await goTo(tab, await ask(tab, "endOfPage()", [endOfPage]));
      const place = await flick(tab, -FLICK_PX);
      assert.ok(place < end, "Der Wisch bewegt die Seite nicht, der Test misst nichts");
      assert.equal(await assertOnePartFillsWindow(tab, "Vom Seitenende nach oben gewischt"), "Schluss mit Fuß");
    }));

  test("In einem breiten Fenster (quer gehaltenes Handy) scrollt man überall frei", () =>
    onPhone(TURNED_PHONE, async (tab) => {
      await scrollToSection(tab, "preise");
      await assertMovesFreely(tab, SHORT_SWIPE_PX, "Von den Tarifen aus");
    }));
}

describeOnPhone("Startseite auf dem Handy: Einrasten der Abschnitte", [sectionTests, endAndFreeTests]);
