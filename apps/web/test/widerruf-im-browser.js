import assert from "node:assert/strict";
import { clickByText, NO_ANSWER, shownText } from "./neue-seite-im-browser.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVICE_UNAVAILABLE = 503;
const TYPED = ["Erika Beispiel", "Hermes Starter", "erika@example.com"];
export const [, , TYPED_EMAIL] = TYPED;
export const RECEIVED_AT = "24. Dezember 2026, 15:10 Uhr (deutsche Zeit)";

const reply = (status, body) => ({ status, headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const WITHDRAWAL_ANSWERS = Object.freeze({
  received: reply(HTTP_OK, { receivedAt: RECEIVED_AT, confirmationSent: true }),
  receivedWithoutMail: reply(HTTP_OK, { receivedAt: RECEIVED_AT, confirmationSent: false }),
  invalidInput: reply(HTTP_BAD_REQUEST, { error: "invalid_input" }),
  tooMany: reply(HTTP_TOO_MANY_REQUESTS, { error: "rate_limited" }),
  none: NO_ANSWER,
});
export const UNDO_ANSWERS = Object.freeze({
  undone: reply(HTTP_OK, { status: "undone" }),
  alreadyEnded: reply(HTTP_CONFLICT, { error: "already_ended" }),
  invalidLink: reply(HTTP_NOT_FOUND, { error: "not_found" }),
  unavailable: reply(HTTP_SERVICE_UNAVAILABLE, { error: "not_saved" }),
});
export const STILL_WAITING = new Promise(() => {});

export const answerToWithdrawal = (answer) => ({ url, method }) => (method === "POST" && new URL(url).pathname.startsWith("/api/widerruf") ? answer : null);

export async function sendFromPage(tab, { button, shows }) {
  await tab.evaluate(`document.querySelectorAll("main input:not([type=hidden])").forEach((field, index) => { field.value = ${JSON.stringify(TYPED)}[index]; })`);
  assert.ok(await tab.evaluate(clickByText("main button", button)), `Auf der Seite fehlt der Knopf „${button}“`);
  await tab.until(`Auf der Seite steht „${shows}“`, `(${shownText})(document.querySelector("main")).includes(${JSON.stringify(shows)})`);
  await tab.settle();
}
