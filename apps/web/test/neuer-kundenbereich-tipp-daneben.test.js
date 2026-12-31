import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { widerrufZustimmung } from "../../../src/i18n/widerruf-zustimmung-text.ts";
import { PLANS, PLAN_PRICES, runningSubscription } from "./bezahlseite.js";
import { NO_SHEET, SHEET, inPage, windowSays } from "./neuer-kundenbereich-blatt.js";
import {
  CALL, PAGE, SKIP, account, answerMinutePackOrdersWith, json, minutePackOrders, openPage, startAccountSite, stopAccountSite, textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const HTTP_OK = 200;
const IPHONE = Object.freeze({ width: 402, height: 714 });
const IPAD_UPRIGHT = Object.freeze({ width: 820, height: 1106 });
const IPAD_SIDEWAYS = Object.freeze({ width: 1180, height: 746 });
const SUBSCRIPTION_PATH = "/api/self-service/billing/subscription";
const MINUTE_PACK_ORDERS = /\/billing\/minute-packs$/;
const PACKS = Object.freeze([
  { slug: "small", minutes: 10, amountCents: 599, currency: "eur", featured: false },
  { slug: "medium", minutes: 30, amountCents: 1299, currency: "eur", featured: true },
  { slug: "large", minutes: 60, amountCents: 2299, currency: "eur", featured: false },
]);

const HALF = 0.5;
const FINGERTIP_PX = 20;
const INTO_ROW_PX = 40;
const SWIPE_PX = 120;
const SWIPE_STEPS = 6;

const IMITATED_IOS_SAFARI_WITHOUT_POINTERDOWN_BESIDE_WINDOW = `addEventListener("pointerdown", (event) => {
  if (event.pointerType === "touch" && event.target instanceof HTMLDialogElement) event.stopImmediatePropagation();
}, true);`;
const COUNT_TAPS = `window.__getippt = 0; addEventListener("click", () => { window.__getippt += 1; }, true);`;

const buttonCalled = (name) => `shownButton(${JSON.stringify(name)})`;
const buttonInRow = (title) => `[...document.querySelectorAll("aside section")].find((row) => oneLine(row.querySelector("h2").textContent) === ${JSON.stringify(title)}).querySelector("button")`;
const CALL_ROW = `callRow(${JSON.stringify(CALL.recipientName)})`;

const MINUTES = { name: "Minuten dazubuchen", opener: buttonCalled("Minuten dazubuchen"), says: "Cent je Minute" };
const CALL_REPORT = { name: "Anruf", opener: CALL_ROW, says: CALL.summary };
const WINDOWS = Object.freeze([
  { name: "Dein Handy", opener: buttonInRow("Dein Handy"), says: "Deine eigene Nummer" },
  { name: "Dein Abo", opener: buttonCalled("Verwalten"), says: "€" },
  MINUTES,
  { name: "Umleitung", opener: buttonCalled("Code zeigen"), says: "**61*" },
  { name: "Deine Gespräche", opener: buttonInRow("Deine Gespräche"), says: "Wortlaut" },
  { name: "Andere KI", opener: buttonCalled("Andere KI"), says: "Auftrag" },
  CALL_REPORT,
]);

const customer = ({ language }) =>
  account({ language, planSlug: "starter", calls: [CALL], minutePacks: { packs: PACKS, zustimmung: widerrufZustimmung(language) } });
const billing = { [SUBSCRIPTION_PATH]: runningSubscription(), [PLANS]: PLAN_PRICES };

async function onTouchScreen(size, check) {
  const beforeScripts = [IMITATED_IOS_SAFARI_WITHOUT_POINTERDOWN_BESIDE_WINDOW, COUNT_TAPS];
  await withTab({ size, touch: true, beforeScripts, reply: customer, answer: ({ url }) => billing[new URL(url).pathname] ?? null }, async (tab) => {
    await openPage(tab);
    await tab.until("Der Anruf steht in der Liste", textIsShown(CALL.recipientName));
    await check(tab);
  });
}

const finger = (tab, type, spots) => tab.cdp("Input.dispatchTouchEvent", { type, touchPoints: spots.map(({ left, top }) => ({ "x": left, "y": top })) });
const middleOf = ({ left, right, top, bottom }) => ({ left: HALF * (left + right), top: HALF * (top + bottom) });

async function tapAt(tab, spot) {
  const before = await tab.evaluate("window.__getippt");
  await finger(tab, "touchStart", [spot]);
  await finger(tab, "touchEnd", []);
  await tab.until(`Der Tipp bei ${spot.left} × ${spot.top} px ist auf der Seite angekommen`, `window.__getippt > ${before}`);
}

async function swipe(tab, from, to) {
  await finger(tab, "touchStart", [from]);
  for (let step = 1; step <= SWIPE_STEPS; step += 1) {
    const part = step / SWIPE_STEPS;
    await finger(tab, "touchMove", [{ left: from.left + (to.left - from.left) * part, top: from.top + (to.top - from.top) * part }]);
  }
  await finger(tab, "touchEnd", []);
  await tab.settle();
}

async function tapOn(tab, name, element) {
  await tab.until(`„${name}“ steht da`, inPage(`Boolean(${element})`));
  await tab.evaluate(inPage(`${element}.scrollIntoView({ block: "center", behavior: "instant" })`));
  await tab.settle();
  await tapAt(tab, middleOf(await tab.evaluate(inPage(`boxOf(${element})`))));
}

async function openWindow(tab, { name, opener, says }) {
  await tapOn(tab, name, opener);
  await tab.until(`Das Fenster „${name}“ ist offen und zeigt „${says}“`, windowSays(says));
  await tab.settle();
}

async function besideWindow(tab) {
  const { left, top } = await tab.evaluate(SHEET);
  const { width, height } = await tab.evaluate("({ width: innerWidth, height: innerHeight })");
  const spot = left >= FINGERTIP_PX ? { left: HALF * left, top: HALF * height } : { left: HALF * width, top: HALF * top };
  assert.ok(Math.max(left, top) >= FINGERTIP_PX, `Neben dem Fenster ist kein Platz für den Finger (links ${left} px, oben ${top} px)`);
  return spot;
}

const closesAfterTapBeside = (tab, name) => tab.until(`Das Fenster „${name}“ schließt nach dem Tipp daneben`, NO_SHEET);

const textInWindow = (tab, text) => tab.evaluate(inPage(`boxOfText(${JSON.stringify(text)})`));

async function assertStillOpen(tab, { says }, message) {
  await tab.settle();
  assert.equal(await tab.evaluate(windowSays(says)), true, message);
}

describe("Kundenbereich /app auf iPhone und iPad: Ein Fenster mit dem Finger schließen (in Chromium nachgebaut: Safari meldet neben dem Fenster kein pointerdown, nur mousedown und click)", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  for (const size of [IPHONE, IPAD_UPRIGHT, IPAD_SIDEWAYS]) {
    test(`${size.width} × ${size.height} px: Ein Tipp neben das Fenster schließt es, bei jedem der sieben Fenster`, async () => {
      await onTouchScreen(size, async (tab) => {
        for (const oneWindow of WINDOWS) {
          await openWindow(tab, oneWindow);
          await tapAt(tab, await besideWindow(tab));
          await closesAfterTapBeside(tab, oneWindow.name);
        }
      });
    });
  }

  test("Liegt hinter dem Tipp ein Anruf, geht nur das Fenster zu. Erst der nächste Tipp an derselben Stelle öffnet den Anruf", async () => {
    await onTouchScreen(IPAD_SIDEWAYS, async (tab) => {
      await openWindow(tab, MINUTES);
      const row = await tab.evaluate(inPage(`boxOf(${CALL_ROW})`));
      const onRowBesideWindow = { left: row.left + INTO_ROW_PX, top: HALF * (row.top + row.bottom) };
      assert.ok(onRowBesideWindow.top > 0, `Der Anruf liegt nicht im Bild (${onRowBesideWindow.top} px), der Test misst nichts`);
      await tapAt(tab, onRowBesideWindow);
      await closesAfterTapBeside(tab, MINUTES.name);
      await tab.settle();
      assert.equal(await tab.evaluate(NO_SHEET), true, "Der Tipp hat hinter dem Fenster ein anderes Fenster geöffnet");
      assert.equal(await tab.evaluate("location.pathname + location.search + location.hash"), PAGE);
      await tapAt(tab, onRowBesideWindow);
      await tab.until("Der Anruf ist nach dem zweiten Tipp offen", windowSays(CALL.summary));
    });
  });

  test("Ein Tipp auf einen Text im Fenster schließt es nicht", async () => {
    await onTouchScreen(IPHONE, async (tab) => {
      await openWindow(tab, CALL_REPORT);
      await tapAt(tab, middleOf(await textInWindow(tab, CALL.summary)));
      await assertStillOpen(tab, CALL_REPORT, "Das Fenster ist nach dem Tipp auf seinen Text zu");
    });
  });

  test("Ein Wisch neben dem Fenster schließt es nicht", async () => {
    await onTouchScreen(IPAD_SIDEWAYS, async (tab) => {
      await openWindow(tab, CALL_REPORT);
      const start = await besideWindow(tab);
      await swipe(tab, start, { ...start, top: start.top - SWIPE_PX });
      await assertStillOpen(tab, CALL_REPORT, "Das Fenster ist nach dem Wisch daneben zu");
    });
  });

  test("Ein Wisch, der im Fenster beginnt und daneben endet, schließt es nicht", async () => {
    await onTouchScreen(IPAD_SIDEWAYS, async (tab) => {
      await openWindow(tab, CALL_REPORT);
      await swipe(tab, middleOf(await textInWindow(tab, CALL.summary)), await besideWindow(tab));
      await assertStillOpen(tab, CALL_REPORT, "Das Fenster ist nach dem Wisch aus dem Fenster heraus zu");
    });
  });

  test("Tippt der Kunde während eines Minutenkaufs daneben, geht das Fenster zu. Der Kauf läuft weiter, und beim nächsten Öffnen stehen die Minuten da", async () => {
    await onTouchScreen(IPHONE, async (tab) => {
      answerMinutePackOrdersWith(json(HTTP_OK, { status: "done", minutes: 30 }));
      const unanswered = tab.hold(MINUTE_PACK_ORDERS);
      await openWindow(tab, MINUTES);
      await tapOn(tab, "Zustimmung", `document.querySelector('dialog[open] input[type="checkbox"]')`);
      await tapOn(tab, "Kaufen", buttonCalled("30 Minuten für 12,99 € kaufen"));
      await tab.until("Der Kauf läuft", inPage(`Boolean(document.querySelector("dialog[open] button:disabled"))`));
      await tab.settle();
      await tapAt(tab, await besideWindow(tab));
      await closesAfterTapBeside(tab, MINUTES.name);
      unanswered.release();
      await openWindow(tab, { ...MINUTES, says: "sind da, du kannst sie sofort nutzen" });
      assert.equal(await tab.evaluate(windowSays("30 Minuten")), true, "Im Fenster steht nicht, dass 30 Minuten da sind");
      assert.equal(minutePackOrders().length, 1, "So viele Bestellungen sind beim Server angekommen");
    });
  });
});
