import assert from "node:assert/strict";
import { DONE, HTTP, PAYMENT_OPEN, RUNNING_SUBSCRIPTION, SHOWN, json, runningSubscription, shownManagement, subscriptionWindow, visibleControl } from "./bezahlseite.js";

const BROWSER_LANGUAGE = Object.freeze({ de: "de-DE", en: "en-US" });
export const SETUP_ID = "seti_attrappe";
export const SETUP_SECRET = `${SETUP_ID}_secret_attrappe`;
export const CHANGE = Object.freeze({ de: /^(?:Zahlungsmittel )?(?:ändern|hinterlegen)$/i, en: /^(?:change|update|add)(?: payment method)?$/i });
export const SAVE = Object.freeze({ de: /^(?:(?:Neues )?Zahlungsmittel )?speichern(?:\s|$)/i, en: /^save(?:\s|$)/i });
export const ABORT = /^Abbrechen$/i;
export const AT_ONCE = Object.freeze({ de: /\bsofort\b/i, en: /immediately|right away|straight away/i });
export const ACTIVE = Object.freeze({ de: /\baktiv\b/i, en: /\bactive\b/i });
export const SAVED = Object.freeze({ de: /Zahlungsmittel ist (?:jetzt )?gespeichert/i, en: /payment method (?:is|has been|was) (?:now )?saved/i });
export const NOT_SAVED = /nicht gespeichert|nicht geklappt|bisherige\w* Zahlungsmittel/i;
export const OLD_CARD = "4242";
export const NEW_CARD = "5555";
export const paymentMethod = Object.freeze({ id: "pm_neu", type: "card", last4: NEW_CARD });
export const WITH_NEW_CARD = runningSubscription({ paymentMethod });
export const UNPAID = runningSubscription(PAYMENT_OPEN);
const SETUP = json(HTTP.ok, { clientSecret: SETUP_SECRET });
export const DUE_CENTS = PAYMENT_OPEN.invoices[0].dueCents;
export const FIRST_PAYMENT_DUE = Object.freeze({ subscription: UNPAID, cents: DUE_CENTS });

export const orderAnnouncing = (announcedCents) => ({ method: "POST", body: { setupIntentId: SETUP_ID, announcedCents } });
export const ORDER = orderAnnouncing(0);
export const ORDER_FOR_OPEN_PAYMENT = orderAnnouncing(DUE_CENTS);
export const isUsable = (pattern) => `${visibleControl(pattern)}?.disabled === false`;
export const textMatches = (pattern) => `${pattern}.test(${SHOWN}.text)`;
export const showsCard = (last4) => `${SHOWN}.text.includes(${JSON.stringify(last4)})`;

export function paymentMethodWindow() {
  const visitWindow = subscriptionWindow();
  return ({ lang = "de", ...given }, check) => visitWindow({ subscription: RUNNING_SUBSCRIPTION, setup: SETUP, browserLanguage: BROWSER_LANGUAGE[lang], ...given }, check);
}

export function confirmingLeadsTo(after, { before = RUNNING_SUBSCRIPTION, answers = [DONE] } = {}) {
  let current = before;
  let times = 0;
  return {
    subscription: () => current,
    confirmMethod() {
      const answer = answers[Math.min(times, answers.length - 1)];
      times += 1;
      current = Array.isArray(after) ? after[Math.min(times, after.length) - 1] : after;
      return answer;
    },
  };
}

export function serverChargesOnlyAnnounced({ before, due }) {
  const charged = [];
  let current = before;
  let dueCents = 0;
  return {
    charged,
    paymentBecomesDue() {
      current = due.subscription;
      dueCents = due.cents;
    },
    answers: {
      subscription: () => current,
      confirmMethod({ announcedCents = 0 }) {
        if (dueCents > announcedCents) return json(HTTP.conflict, { error: "amount_not_announced" });
        if (dueCents > 0) charged.push(dueCents);
        dueCents = 0;
        current = WITH_NEW_CARD;
        return DONE;
      },
    },
  };
}

export async function click(tab, pattern) {
  await tab.until(`${pattern} lässt sich drücken`, isUsable(pattern));
  await tab.evaluate(`${visibleControl(pattern)}.click()`);
}

export async function fieldShown(tab, lang = "de") {
  await tab.until(`Das Zahlungsfeld von Stripe und der Knopf ${SAVE[lang]} stehen da`, `${SHOWN}.paymentFields === 1 && ${isUsable(SAVE[lang])}`);
  await tab.settle();
  return tab.evaluate(SHOWN);
}

export async function openField(tab, lang = "de", press = click) {
  await tab.until(`Der Knopf ${CHANGE[lang]} steht da`, isUsable(CHANGE[lang]));
  await tab.settle();
  await press(tab, CHANGE[lang]);
  return fieldShown(tab, lang);
}

export async function saveNewCard(tab, lang = "de") {
  await openField(tab, lang);
  await click(tab, SAVE[lang]);
}

export async function look(tab, what, condition) {
  await tab.until(what, `${SHOWN}.paymentFields === 0 && ${condition}`);
  return shownManagement(tab);
}

export async function newCardIsShown(tab) {
  const seen = await look(tab, "Das neue Zahlungsmittel steht da", showsCard(NEW_CARD));
  assert.ok(!seen.text.includes(OLD_CARD), "Das alte Zahlungsmittel steht noch da");
  assert.doesNotMatch(seen.text, NOT_SAVED, "Die Seite sagt, es habe nicht geklappt, obwohl das neue Zahlungsmittel gilt");
  return seen;
}

export async function oldCardStays(tab) {
  await tab.until("Eine Meldung mit Kontakt oder dem Grund steht da", `${SHOWN}.messages.length > 0`);
  await tab.settle();
  const seen = await tab.evaluate(SHOWN);
  assert.ok(seen.text.includes(OLD_CARD), `Das bisherige Zahlungsmittel gilt weiter und steht nicht da (gesehen: ${seen.text})`);
  assert.ok(!seen.text.includes(NEW_CARD));
  assert.doesNotMatch(seen.text, SAVED.de, "Die Seite sagt, das neue Zahlungsmittel sei gespeichert");
  return seen;
}

export async function tryAgain(tab) {
  if (await tab.evaluate(isUsable(SAVE.de))) await click(tab, SAVE.de);
  else await saveNewCard(tab);
}

export async function newClickChargesTheShownAmounts(tab, { charged, amounts, cents, again = tryAgain }) {
  const everythingShown = `${amounts.map((amount) => textMatches(new RegExp(amount))).join(" && ")} && ${textMatches(AT_ONCE.de)}`;
  const buttonShown = `(${isUsable(SAVE.de)} || ${isUsable(CHANGE.de)})`;
  await tab.until(`Die fälligen Beträge ${amounts.join(" und ")}, „sofort“ und ein Knopf stehen da`, `${everythingShown} && ${buttonShown}`);
  await oldCardStays(tab);
  assert.deepEqual(charged, [], "Es wird abgebucht, bevor der Kunde den Betrag gesehen und noch einmal geklickt hat");
  await again(tab);
  assert.match((await newCardIsShown(tab)).text, ACTIVE.de);
  assert.deepEqual(charged, [cents]);
}
