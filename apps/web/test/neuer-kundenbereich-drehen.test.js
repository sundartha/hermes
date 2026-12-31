import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { widerrufZustimmung } from "../../../src/i18n/widerruf-zustimmung-text.ts";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { NO_SHEET, WINDOW_OPEN, inPage, tapClose, tapInto } from "./neuer-kundenbereich-blatt.js";
import {
  CALL, NUMBER_SHOWN, SKIP, account, cardSays, lookWhen, openPage, startAccountSite, stopAccountSite, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const TABLET_SIDEWAYS = Object.freeze({ width: 1180, height: 746 });
const TABLET_UPRIGHT = Object.freeze({ width: 820, height: 1106 });
const PHONE_SIDEWAYS = Object.freeze({ width: 874, height: 292 });
const PHONE_UPRIGHT = Object.freeze({ width: 402, height: 714 });
const FOUR_TURNS = Object.freeze([
  { from: TABLET_SIDEWAYS, to: TABLET_UPRIGHT },
  { from: TABLET_UPRIGHT, to: TABLET_SIDEWAYS },
  { from: PHONE_UPRIGHT, to: PHONE_SIDEWAYS },
  { from: PHONE_SIDEWAYS, to: PHONE_UPRIGHT },
]);

const NAMES = Object.freeze(["Agrippa", "Brutus", "Cicero", "Drusus", "Ennius", "Fabius", "Galba", "Hadrian", "Iulia", "Livia", "Marius", "Nerva"]);
const NO_CALLS = 0;
const THREE_CALLS = 3;
const TWELVE_CALLS = 12;
const PACKS = Object.freeze([
  { slug: "small", minutes: 10, amountCents: 599, currency: "eur", featured: false },
  { slug: "medium", minutes: 30, amountCents: 1299, currency: "eur", featured: true },
  { slug: "large", minutes: 60, amountCents: 2299, currency: "eur", featured: false },
]);

const JUST_TURNED_MS = 50;
const SAFARI_IS_TURNING_MS = 300;
const TURN_IS_LONG_OVER_MS = 3000;
const PART_WAY_DOWN_PX = 300;
const SCROLLED_BY_CUSTOMER_PX = 300;
const CLEARLY_SCROLLED_PX = 200;
const FINGER_STEPS = 10;
const HALF = 0.5;
const ROUNDING_PX = 1;

const cardPart = (title) => `[...shownCard().querySelectorAll("section")].find((part) => isShown(part) && oneLine(part.querySelector("h2").textContent) === ${JSON.stringify(title)})`;
const YOUR_PHONE = Object.freeze({ name: "Dein Handy", part: cardPart("Dein Handy") });
const TALK_TIME = Object.freeze({ name: "Gesprächszeit übrig", part: cardPart("Gesprächszeit übrig") });
const THIRD_CALL = Object.freeze({ name: "Cicero", part: `callRow("Cicero")` });
const boxOfPart = (part) => inPage(`boxOf(${part})`);
const buttonIn = (part) => inPage(`${part}.querySelector("button")`);

const sizeName = ({ width, height }) => `${width} × ${height}`;
const turnName = ({ from, to }) => `${sizeName(from)} → ${sizeName(to)} px`;
const scrollPosition = (tab) => tab.evaluate("Math.round(scrollY)");

const customerWith = (count) => ({ language }) =>
  account({
    language,
    planSlug: "starter",
    privateNumber: "+491701234567",
    minutePacks: { packs: PACKS, zustimmung: widerrufZustimmung(language) },
    calls: NAMES.slice(0, count).map((name) => ({ ...CALL, id: `call_${name}`, recipientName: name })),
  });

async function visit({ size, calls = THREE_CALLS, touch = false }, check) {
  await withTab({ size, touch, reply: customerWith(calls), testuhr: true }, async (tab) => {
    await openPage(tab);
    await lookWhen(tab, `Die Karte zeigt die Nummer „${NUMBER_SHOWN}“`, cardSays(NUMBER_SHOWN));
    await check(tab);
  });
}

async function resizeAndWait(tab, size, ms = TURN_IS_LONG_OVER_MS) {
  await tab.resize(size);
  await uhrVorstellen(tab, ms);
}

async function scrollTo(tab, top) {
  await tab.evaluate(`scrollTo({ top: ${top}, behavior: "instant" })`);
  await tab.settle();
}

const scrollToEnd = (tab) => scrollTo(tab, "document.documentElement.scrollHeight");

async function scrollToMiddle(tab, part) {
  await tab.evaluate(inPage(`${part}.scrollIntoView({ block: "center", behavior: "instant" })`));
  await tab.settle();
}

async function assertWhollyInView(tab, { name, part }, when) {
  const { top, bottom } = await tab.evaluate(boxOfPart(part));
  const height = await tab.evaluate("innerHeight");
  assert.ok(
    top >= -ROUNDING_PX && bottom <= height + ROUNDING_PX,
    `${when} steht „${name}“ bei ${Math.round(top)} bis ${Math.round(bottom)} px, ganz im Bild wäre zwischen 0 und ${height} px`,
  );
}

const assertPhoneInView = (tab, when) => assertWhollyInView(tab, YOUR_PHONE, when);

async function assertFillsWindow(tab, { name, part }) {
  const { top, bottom } = await tab.evaluate(boxOfPart(part));
  const height = await tab.evaluate("innerHeight");
  assert.ok(
    top <= ROUNDING_PX && bottom >= height - ROUNDING_PX,
    `„${name}“ ist höher als das Fenster und soll es von 0 bis ${height} px füllen, steht aber bei ${Math.round(top)} bis ${Math.round(bottom)} px`,
  );
}

async function openFrom(tab, { name, part }) {
  await tab.clickOn(`Der Knopf bei „${name}“`, buttonIn(part));
  await tab.until(`Das Fenster von „${name}“ ist offen`, WINDOW_OPEN);
}

async function closeWindow(tab) {
  await tapClose(tab);
  await tab.until("Das Fenster ist zu", NO_SHEET);
  await tab.settle();
}

function ignoreScrollCommandsWhileTurning(turningMs) {
  let turningUntil = 0;
  const isTurning = () => performance.now() < turningUntil;
  addEventListener("resize", () => { turningUntil = performance.now() + turningMs; }, { capture: true });
  for (const [owner, names] of [
    [window, ["scroll", "scrollTo", "scrollBy"]],
    [Element.prototype, ["scroll", "scrollTo", "scrollBy", "scrollIntoView"]],
  ]) {
    for (const name of names) {
      const command = owner[name];
      owner[name] = function scrollUnlessTurning(...given) {
        if (!isTurning()) command.apply(this, given);
      };
    }
  }
  const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
  Object.defineProperty(Element.prototype, "scrollTop", {
    ...scrollTop,
    set(top) {
      if (!isTurning()) scrollTop.set.call(this, top);
    },
  });
}

async function putFingerDown(tab) {
  const touch = (type, touchPoints) => tab.cdp("Input.dispatchTouchEvent", { type, touchPoints });
  const { left, top } = { left: HALF * PHONE_UPRIGHT.width, top: HALF * PHONE_SIDEWAYS.height };
  await touch("touchStart", [{ "x": left, "y": top }]);
  return {
    async pullDown(distance) {
      for (let step = 1; step <= FINGER_STEPS; step += 1) await touch("touchMove", [{ "x": left, "y": top + (distance * step) / FINGER_STEPS }]);
      await tab.settle();
    },
    letGo: () => touch("touchEnd", []),
  };
}

async function assertScrolledUpSince(tab, before) {
  const moved = before - (await scrollPosition(tab));
  assert.ok(moved >= CLEARLY_SCROLLED_PX, `Die Seite steht ${moved} px weiter oben als direkt nach dem Drehen, mindestens ${CLEARLY_SCROLLED_PX} px sollen es sein`);
}

function withoutWindowTests() {
  for (const { from, to, calls } of [
    { from: TABLET_SIDEWAYS, to: TABLET_UPRIGHT, calls: THREE_CALLS },
    { from: TABLET_SIDEWAYS, to: TABLET_UPRIGHT, calls: NO_CALLS },
    { from: TABLET_SIDEWAYS, to: TABLET_UPRIGHT, calls: TWELVE_CALLS },
    { from: PHONE_UPRIGHT, to: PHONE_SIDEWAYS, calls: THREE_CALLS },
  ]) {
    test(`${turnName({ from, to })} und zurück, ${calls} Anrufe: Wer ganz unten „Dein Handy“ sieht, sieht es nach jedem Drehen wieder ganz`, async () => {
      await visit({ size: from, calls }, async (tab) => {
        await scrollToEnd(tab);
        await assertPhoneInView(tab, "Vor dem Drehen");
        await resizeAndWait(tab, to);
        await assertPhoneInView(tab, "Nach dem Drehen");
        await resizeAndWait(tab, from);
        await assertPhoneInView(tab, "Nach dem Zurückdrehen");
      });
    });
  }

  for (const { from, to } of [
    { from: TABLET_UPRIGHT, to: TABLET_SIDEWAYS },
    { from: PHONE_SIDEWAYS, to: PHONE_UPRIGHT },
  ]) {
    test(`${turnName({ from, to })}: Wer „Dein Handy“ in der Mitte hat, sieht es nach dem Drehen wieder ganz`, async () => {
      await visit({ size: from }, async (tab) => {
        await scrollToMiddle(tab, YOUR_PHONE.part);
        await assertPhoneInView(tab, "Vor dem Drehen");
        await resizeAndWait(tab, to);
        await assertPhoneInView(tab, "Nach dem Drehen");
      });
    });
  }
}

function withWindowTests() {
  for (const { from, to } of FOUR_TURNS) {
    test(`${turnName({ from, to })} mit offenem Fenster „Dein Handy“: Nach dem Schließen ist „Dein Handy“ ganz zu sehen`, async () => {
      await visit({ size: from }, async (tab) => {
        await openFrom(tab, YOUR_PHONE);
        await resizeAndWait(tab, to);
        await closeWindow(tab);
        await assertPhoneInView(tab, "Nach dem Schließen");
      });
    });
  }

  for (const { from, to } of FOUR_TURNS.filter((turn) => turn.to !== PHONE_SIDEWAYS)) {
    test(`${turnName({ from, to })} mit offenem Minuten-Fenster: Nach dem Schließen ist „Gesprächszeit übrig“ ganz zu sehen`, async () => {
      await visit({ size: from }, async (tab) => {
        await openFrom(tab, TALK_TIME);
        await resizeAndWait(tab, to);
        await closeWindow(tab);
        await assertWhollyInView(tab, TALK_TIME, "Nach dem Schließen");
      });
    });
  }

  test("402 × 714 → 874 × 292 px mit offenem Minuten-Fenster: Nach dem Schließen füllt „Gesprächszeit übrig“ das Bild, weil es höher ist", async () => {
    await visit({ size: PHONE_UPRIGHT }, async (tab) => {
      await openFrom(tab, TALK_TIME);
      await resizeAndWait(tab, PHONE_SIDEWAYS);
      await closeWindow(tab);
      await assertFillsWindow(tab, TALK_TIME);
    });
  });

  test("1180 × 746 → 820 × 1106 px: Wer das Minuten-Fenster von ganz oben öffnet und dreht, sieht nach dem Schließen „Gesprächszeit übrig“", async () => {
    await visit({ size: TABLET_SIDEWAYS }, async (tab) => {
      await tapInto(tab, await tab.evaluate(inPage(`boxOf(${TALK_TIME.part}.querySelector("button"))`)));
      await tab.until("Das Minuten-Fenster ist offen", WINDOW_OPEN);
      assert.equal(await scrollPosition(tab), 0, "Das Fenster wurde nicht von ganz oben geöffnet");
      await resizeAndWait(tab, TABLET_UPRIGHT);
      await closeWindow(tab);
      await assertWhollyInView(tab, TALK_TIME, "Nach dem Schließen");
    });
  });

  test("402 × 714 → 874 × 292 px mit offenem drittem Anruf: Nach dem Schließen ist seine Zeile ganz zu sehen", async () => {
    await visit({ size: PHONE_UPRIGHT }, async (tab) => {
      await tab.clickOn(`Die Zeile von „${THIRD_CALL.name}“`, inPage(THIRD_CALL.part));
      await tab.until(`Der Anruf „${THIRD_CALL.name}“ ist offen`, WINDOW_OPEN);
      await resizeAndWait(tab, PHONE_SIDEWAYS);
      await closeWindow(tab);
      await assertWhollyInView(tab, THIRD_CALL, "Nach dem Schließen");
    });
  });
}

function nothingMovesTests() {
  for (const { from, to } of FOUR_TURNS) {
    test(`${turnName({ from, to })}: Wer wieder ganz nach oben gerollt ist, bleibt nach dem Drehen ganz oben`, async () => {
      await visit({ size: from }, async (tab) => {
        await scrollToEnd(tab);
        await scrollTo(tab, 0);
        await resizeAndWait(tab, to);
        assert.equal(await scrollPosition(tab), 0, "Rollposition nach dem Drehen in px");
      });
    });
  }

  for (const { what, from, to } of [
    { what: "Safari blendet am iPhone seine Leisten aus", from: PHONE_UPRIGHT, to: { width: 402, height: 780 } },
    { what: "Safari blendet am iPad seine Leisten ein", from: TABLET_UPRIGHT, to: { width: 820, height: 1040 } },
    { what: "Das Fenster wird so niedrig, dass es breiter als hoch ist", from: TABLET_UPRIGHT, to: { width: 820, height: 790 } },
    { what: "Das Fenster wird am Rechner schmaler gezogen", from: { width: 1100, height: 700 }, to: { width: 1060, height: 700 } },
  ]) {
    test(`${turnName({ from, to })}, ${what}: Die Seite bewegt sich nicht`, async () => {
      await visit({ size: from }, async (tab) => {
        await scrollTo(tab, PART_WAY_DOWN_PX);
        await resizeAndWait(tab, to);
        assert.equal(await scrollPosition(tab), PART_WAY_DOWN_PX, "Rollposition nach der Änderung in px");
      });
    });
  }

  test("1100 × 700 → 1060 × 700 px, das Fenster wird am Rechner ganz unten schmaler gezogen: Die Seite bewegt sich nicht", async () => {
    await visit({ size: { width: 1100, height: 700 } }, async (tab) => {
      await scrollToEnd(tab);
      const atEnd = await scrollPosition(tab);
      await resizeAndWait(tab, { width: 1060, height: 700 });
      assert.equal(await scrollPosition(tab), atEnd, "Rollposition nach der Änderung in px");
    });
  });
}

function rightAfterTurningTests() {
  test("Verschiebt Safari die Seite nach dem Drehen von selbst noch einmal, ist „Dein Handy“ danach trotzdem ganz zu sehen", async () => {
    await visit({ size: TABLET_SIDEWAYS }, async (tab) => {
      await scrollToEnd(tab);
      const beforeTurning = await scrollPosition(tab);
      await resizeAndWait(tab, TABLET_UPRIGHT, JUST_TURNED_MS);
      await scrollTo(tab, beforeTurning);
      await uhrVorstellen(tab, TURN_IS_LONG_OVER_MS);
      await assertPhoneInView(tab, "Nach dem Sprung der Seite");
    });
  });

  test("Führt Safari Rollbefehle der Seite während der Drehanimation nicht aus, ist „Dein Handy“ danach trotzdem ganz zu sehen", async () => {
    await visit({ size: TABLET_SIDEWAYS }, async (tab) => {
      await tab.evaluate(`(${ignoreScrollCommandsWhileTurning})(${SAFARI_IS_TURNING_MS})`);
      await scrollToEnd(tab);
      await assertPhoneInView(tab, "Vor dem Drehen");
      await resizeAndWait(tab, TABLET_UPRIGHT);
      await assertPhoneInView(tab, "Nach der Drehanimation");
    });
  });

  for (const { means, touch, scrollUp } of [
    { means: "dem Mausrad", touch: false, scrollUp: (tab) => tab.turnWheel(SCROLLED_BY_CUSTOMER_PX) },
    { means: "dem Finger", touch: true, scrollUp: (tab) => tab.swipe(SCROLLED_BY_CUSTOMER_PX) },
  ]) {
    test(`Wer direkt nach dem Drehen mit ${means} nach oben rollt, bleibt dort, wohin er gerollt ist`, async () => {
      await visit({ size: PHONE_SIDEWAYS, touch }, async (tab) => {
        await scrollToMiddle(tab, YOUR_PHONE.part);
        await resizeAndWait(tab, PHONE_UPRIGHT, JUST_TURNED_MS);
        const afterTurning = await scrollPosition(tab);
        await scrollUp(tab);
        await uhrVorstellen(tab, TURN_IS_LONG_OVER_MS);
        await assertScrolledUpSince(tab, afterTurning);
      });
    });
  }

  test("Wer beim Drehen den Finger schon auf dem Bildschirm hat und danach zieht, bleibt dort, wohin er gezogen hat", async () => {
    await visit({ size: PHONE_SIDEWAYS, touch: true }, async (tab) => {
      await scrollToMiddle(tab, YOUR_PHONE.part);
      const finger = await putFingerDown(tab);
      await resizeAndWait(tab, PHONE_UPRIGHT, JUST_TURNED_MS);
      const afterTurning = await scrollPosition(tab);
      await finger.pullDown(SCROLLED_BY_CUSTOMER_PX);
      await finger.letGo();
      await uhrVorstellen(tab, TURN_IS_LONG_OVER_MS);
      await assertScrolledUpSince(tab, afterTurning);
    });
  });

  test("Wer direkt nach dem Drehen zum dritten Anruf rollt und noch einmal dreht, sieht diesen Anruf", async () => {
    await visit({ size: PHONE_SIDEWAYS }, async (tab) => {
      await scrollToMiddle(tab, YOUR_PHONE.part);
      await resizeAndWait(tab, PHONE_UPRIGHT, JUST_TURNED_MS);
      const { top, bottom } = await tab.evaluate(boxOfPart(THIRD_CALL.part));
      await tab.turnWheel(HALF * (PHONE_UPRIGHT.height - top - bottom));
      await assertWhollyInView(tab, THIRD_CALL, "Nach dem Rollen");
      await resizeAndWait(tab, PHONE_SIDEWAYS);
      await assertWhollyInView(tab, THIRD_CALL, "Nach dem zweiten Drehen");
    });
  });
}

describe("Kundenbereich /app: Nach dem Drehen von iPad oder iPhone ist zu sehen, was vorher zu sehen war", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  withoutWindowTests();
  withWindowTests();
  nothingMovesTests();
  rightAfterTurningTests();
});
