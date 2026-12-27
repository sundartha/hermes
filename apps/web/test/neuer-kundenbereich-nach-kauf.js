import assert from "node:assert/strict";
import { ACCOUNT_PAGE, ANONYMOUS, BUY, HTTP, json, paymentPage } from "./bezahlseite.js";
import { IN_PAGE, LEAVE_TAB, NUMBER_SHOWN, PAYMENT_PATH, RETURN_TO_TAB, TAB_AND_CLOCK, account, cardSays } from "./neuer-kundenbereich-im-browser.js";

export const PENDING = "?sub=pending&tarif=starter";
const WAIT_MS = 50;
const MOST_WAITS = 300;
export const LONG_ENOUGH_FOR_A_REQUEST_MS = 500;

export const ZEITGRENZE_MS = 120_000;
export const NEXT_LOOK_AT_PAYMENT_MS = 4000;
export const TIME_TO_ACT_ON_ITS_OWN_MS = 60_000;

export const PAYMENT_ARRIVED = /Deine Zahlung ist da.*Nummer kommt gleich/i;
export const PAYMENT_STILL_RUNNING = /Zahlung läuft noch.*nicht noch einmal/i;
export const NO_SUBSCRIPTION = /gerade kein laufendes Abo.*nicht noch einmal/i;
export const EXPIRED = /Anmeldung ist abgelaufen/i;

export const customer = ({ emailBerichtigbar, ...options } = {}) => (language) =>
  json(HTTP.ok, { ...JSON.parse(account({ language, ...options }).body), emailBerichtigbar });
export const SERVER_ERROR = json(HTTP.serverError, { error: "internal" });
export const billingStatus = (zustand, status = "pending") => json(HTTP.ok, { statusLine: "", hasCard: true, planSlug: "starter", status, zustand, numberSetupFeeCents: 299, currency: "eur" });
export const PAYMENT_RUNNING = billingStatus("zahlung_offen");
export const SUBSCRIPTION_ENDED = billingStatus("beendet");
export const SETTLED = Object.freeze({ state: customer({ planSlug: "starter" }), billingStatus: billingStatus("aktiv", "active") });
export const SIGNED_OUT = Object.freeze({ state: ANONYMOUS, billingStatus: ANONYMOUS });

function whatTheCustomerSees() {
  const area = document.querySelector("dialog[open]") ?? document.body;
  const words = (element) => element.innerText.replace(/\s+/g, " ").trim();
  const inArea = (selector) => [...area.querySelectorAll(selector)].filter((element) => element.checkVisibility() && !element.closest("footer"));
  const parts = area === document.body ? inArea("body > :not(main, script), main > *") : [area];
  return {
    path: location.pathname.replace(/\/$/, ""),
    text: parts.map(words).join(" "),
    links: inArea("a[href]").map((link) => ({ text: words(link), href: link.href })),
    buttons: inArea("button").map(words),
    messages: inArea('[role="alert"], [role="status"], [aria-live]').map(words).filter(Boolean),
    paymentFields: inArea("iframe").length,
  };
}

export const SEEN = `(${whatTheCustomerSees})()`;
export const EVERYTHING_SHOWN = `(() => { ${IN_PAGE}; return whatIsShown(); })()`;
export const messageSays = (pattern) => `${SEEN}.messages.some((message) => ${pattern}.test(message))`;
export const button = (pattern) => `[...(document.querySelector("dialog[open]") ?? document.body).querySelectorAll("button")].find((one) => one.checkVisibility() && ${pattern}.test(one.innerText.trim()))`;
export const isUsable = (pattern) => `${button(pattern)}?.disabled === false`;
export const SIGN_IN_LINK = `${SEEN}.links.some(({ href }) => new URL(href).pathname === "/auth/login")`;

export async function look(tab, what, condition) {
  await tab.until(what, condition);
  await tab.settle();
  return tab.evaluate(SEEN);
}

export const shownMessage = (tab, pattern) => look(tab, `Auf /app steht eine Meldung (role=alert, role=status oder aria-live) ${pattern}`, messageSays(pattern));
export const shownAccount = (tab) => look(tab, "Der Kundenbereich mit der Nummer in der Karte steht da", cardSays(NUMBER_SHOWN));

export const click = (tab, pattern) => tab.clickOn(`Knopf ${pattern}`, button(pattern));

export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitUntil(reached, message) {
  for (let tries = 0; !reached() && tries < MOST_WAITS; tries += 1) await pause(WAIT_MS);
  assert.ok(reached(), message);
}

export async function leaveAndReturn(tab) {
  await tab.evaluate(LEAVE_TAB);
  await tab.evaluate(RETURN_TO_TAB);
}

export function assertNoSecondPurchase(seen, { tab, orders }) {
  assert.equal(seen.path, ACCOUNT_PAGE, "Die Seite schickt den Kunden weg");
  assert.deepEqual(tab.requests.filter((url) => new URL(url).pathname.replace(/\/$/, "") === PAYMENT_PATH), [], "Der Browser wurde zum Bezahlen geschickt");
  assert.deepEqual(seen.links.filter(({ href }) => /\/bezahlen|#preise|#pricing/.test(href)), [], "Die Seite lädt einen Kunden, der vielleicht schon bezahlt hat, zum zweiten Kauf ein");
  assert.ok(!Object.values(BUY).some((label) => seen.buttons.includes(label)), "Die Seite zeigt den Kaufknopf");
  assert.equal(seen.paymentFields, 0, "Die Seite zeigt ein Zahlungsfeld");
  assert.deepEqual(orders, [], "Schon das Öffnen legt eine neue Bestellung an");
}

export function accountPage(buildName) {
  const visitSite = paymentPage(buildName);
  const visit = (given, check) => visitSite({ page: ACCOUNT_PAGE, beforeScripts: [TAB_AND_CLOCK], ...given }, check);
  return { visit, comesBackFromPayment: (given, check) => visit({ search: PENDING, ...given }, check) };
}
