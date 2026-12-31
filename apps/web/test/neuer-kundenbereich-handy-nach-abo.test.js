import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { widerrufZustimmung } from "../../../src/i18n/widerruf-zustimmung-text.ts";
import { ACCOUNT_PAGE, HTTP, OWN_SUBSCRIPTION, PLAN_PRICES, SKIP, accountMatching, json, paymentPage, runningSubscription } from "./bezahlseite.js";
import { NO_SHEET, WINDOW_OPEN, WINDOW_TEXTS, inPage, tapClose, windowSays } from "./neuer-kundenbereich-blatt.js";
import { WAITING_FOR_CALL } from "./neuer-kundenbereich-im-browser.js";

const MASKED = "+43 660 ••• 21";
const PACKS = [
  { slug: "small", minutes: 10, amountCents: 599, currency: "eur", featured: false },
  { slug: "medium", minutes: 30, amountCents: 1299, currency: "eur", featured: true },
  { slug: "large", minutes: 60, amountCents: 2299, currency: "eur", featured: false },
];

const NOT_CONNECTED = ["Deine eigene Nummer", "Damit Hermes dich erkennt, wenn ihr telefoniert.", "Mein Handy verbinden"];
const CONNECTED = ["Deine eigene Nummer", "Hermes erkennt dich an +43 660 ••• 21, wenn er dich anruft und wenn du ihn anrufst.", "Ändern", "Entfernen"];
const WAITING = ["Deine eigene Nummer", "Ruf jetzt Hermes an. Es ertönt kurz das Besetztzeichen, das ist richtig so. Du hast 10 Minuten.", "+1 415 555 0123"];

const cardButton = (name) => inPage(`shownButton(${JSON.stringify(name)}, { scope: shownCard() ?? document.createElement("aside") })`);
const windowButton = (name) => inPage(`shownButton(${JSON.stringify(name)}, { scope: document.querySelector("dialog[open]") })`);
const PHONE_BUTTON = inPage(`(() => {
  const row = [...document.querySelectorAll("aside *")].findLast((one) => isShown(one) && one.textContent.includes("Dein Handy") && one.querySelector("button"));
  return row && [...row.querySelectorAll("button")].find(isShown);
})()`);
const ERROR_SHOWN = inPage(`[...document.querySelectorAll('dialog[open] [role="alert"]')].some((one) => isShown(one) && oneLine(one.innerText))`);

const visitPage = paymentPage();

function withRunningSubscription({ privateNumber = null, handyFenster = null, minutePacks = null, ...options }, check) {
  const state = (language) => accountMatching(runningSubscription(), language, { privateNumber, handyFenster, minutePacks });
  return visitPage({ page: ACCOUNT_PAGE, subscription: runningSubscription(), state, plans: PLAN_PRICES, ...options }, ({ tab }) => check(tab));
}

async function click(tab, name, button) {
  await tab.until(`Der Knopf „${name}“ steht da`, `Boolean(${button})`);
  await tab.settle();
  await tab.evaluate(`${button}.click()`);
}

const subscriptionIsShown = (tab) => tab.until("Das Abo-Fenster zeigt das Abo mit seinem Preis", windowSays("€"));

async function closeWindow(tab) {
  await tapClose(tab);
  await tab.until("Das Fenster ist zu", NO_SHEET);
}

async function lookAtSubscription(tab) {
  await click(tab, "Verwalten", cardButton("Verwalten"));
  await subscriptionIsShown(tab);
  await closeWindow(tab);
}

async function assertPhoneWindowShows(tab, expected) {
  await click(tab, "Dein Handy", PHONE_BUTTON);
  await tab.until("Das Fenster „Dein Handy“ ist offen", WINDOW_OPEN);
  await tab.settle();
  const text = (await tab.evaluate(WINDOW_TEXTS)).join(" ");
  const missing = expected.filter((part) => !text.includes(part));
  assert.deepEqual(missing, [], `Im Fenster „Dein Handy“ fehlt etwas. Zu sehen ist nur: „${text}“`);
}

describe("Das Fenster „Dein Handy“, nachdem das Abo-Fenster offen war", { skip: SKIP }, () => {
  test("Ohne verbundenes Handy kann der Kunde es nach einem Blick ins Abo verbinden", async () => {
    await withRunningSubscription({}, async (tab) => {
      await lookAtSubscription(tab);
      await assertPhoneWindowShows(tab, NOT_CONNECTED);
    });
  });

  test("Mit verbundenem Handy kann der Kunde es nach einem Blick ins Abo ändern und entfernen", async () => {
    await withRunningSubscription({ privateNumber: MASKED }, async (tab) => {
      await lookAtSubscription(tab);
      await assertPhoneWindowShows(tab, CONNECTED);
    });
  });

  test("Wartet Hermes auf den Anruf, sieht der Kunde auch nach einem Blick ins Abo, welche Nummer er anrufen soll", async () => {
    await withRunningSubscription({ handyFenster: WAITING_FOR_CALL }, async (tab) => {
      await lookAtSubscription(tab);
      await assertPhoneWindowShows(tab, WAITING);
    });
  });

  test("Wer über den Link zum Abo einsteigt, kann danach sein Handy verbinden", async () => {
    await withRunningSubscription({ search: OWN_SUBSCRIPTION }, async (tab) => {
      await subscriptionIsShown(tab);
      await closeWindow(tab);
      await assertPhoneWindowShows(tab, NOT_CONNECTED);
    });
  });

  test("Wer vom Minuten-Fenster über „Tarif ansehen“ zum Abo geht, kann danach sein Handy verbinden", async () => {
    await withRunningSubscription({ minutePacks: { packs: PACKS, zustimmung: widerrufZustimmung("de") } }, async (tab) => {
      await click(tab, "Minuten dazubuchen", cardButton("Minuten dazubuchen"));
      await tab.until("Das Fenster zeigt die Pakete", windowSays("Cent je Minute"));
      await click(tab, "Tarif ansehen", windowButton("Tarif ansehen"));
      await tab.until("Statt der Pakete ist das Abo offen", `${WINDOW_OPEN} && !${windowSays("Cent je Minute")}`);
      await subscriptionIsShown(tab);
      await closeWindow(tab);
      await assertPhoneWindowShows(tab, NOT_CONNECTED);
    });
  });

  test("Lässt sich das Abo nicht laden, kann der Kunde danach trotzdem sein Handy verbinden", async () => {
    await withRunningSubscription({ subscription: json(HTTP.badGateway, { error: "billing_unavailable" }) }, async (tab) => {
      await click(tab, "Verwalten", cardButton("Verwalten"));
      await tab.until("Das Abo-Fenster meldet den Fehler", ERROR_SHOWN);
      await closeWindow(tab);
      await assertPhoneWindowShows(tab, NOT_CONNECTED);
    });
  });
});
