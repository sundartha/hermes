import { AUTH_STATE, NUMBER_STATUS, agentInfo, quotaFrom } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { copyText } from "../gestaltung/kopieren.js";
import { reload, section, signOut } from "./sitzung.js";

const FEEDBACK_MS = 1800;
const US_NUMBER = /^\+1(\d{3})(\d{3})(\d{4})$/;
const OWN_STATUS_TEXT = Object.freeze({
  [NUMBER_STATUS.BLOCKED]: "konto.nummerHaengt",
  [NUMBER_STATUS.NONE]: "konto.nummerFehlt",
});
const NEEDS_CONTACT = Object.freeze([NUMBER_STATUS.FAILED, NUMBER_STATUS.BLOCKED, NUMBER_STATUS.NONE]);

const byId = (id) => document.getElementById(id);
const signIn = byId("kb-anmelden");
const signInTitle = byId("kb-anmelden-titel");
const signInText = byId("kb-anmelden-text");
const failure = byId("kb-fehler");
const retry = byId("kb-nochmal");
const email = byId("kb-email");
const signOutButton = byId("kb-abmelden");
const signOutFailed = byId("kb-abmelden-fehler");
const area = byId("kb-nummer");
const row = byId("kb-nummer-zeile");
const digits = byId("kb-nummer-ziffern");
const button = byId("kb-nummer-kopieren");
const hint = byId("kb-nummer-hinweis");
const status = byId("kb-nummer-stand");
const contact = byId("kb-nummer-kontakt");

let number = "";
let restingHint = "";
let feedbackTimer = null;

function showResting() {
  clearTimeout(feedbackTimer);
  button.textContent = t("konto.kopieren");
  hint.textContent = restingHint;
}

async function copyNumber() {
  const copied = await copyText(number, digits);
  showResting();
  hint.textContent = t(copied ? "konto.inAblage" : "konto.markiert");
  if (!copied) return;
  button.textContent = t("konto.kopiert");
  feedbackTimer = setTimeout(showResting, FEEDBACK_MS);
}

function answerKey(data) {
  const zustand = data.subscription?.zustand;
  if (zustand === "zahlung_offen") return "konto.niemandZahlung";
  const quota = quotaFrom(data);
  if (zustand !== "aktiv" || !quota) return "";
  return quota.remainingMinutes > 0 ? "konto.gehtRan" : "konto.niemandZeit";
}

function numberView(data) {
  const { number: active, numberStatus, numberStatusText } = agentInfo(data);
  if (active) return { number: active, hint: answerKey(data), status: "", ownStatus: "", contact: false };
  return {
    number: "",
    hint: "",
    status: numberStatusText,
    ownStatus: OWN_STATUS_TEXT[numberStatus] ?? "",
    contact: NEEDS_CONTACT.includes(numberStatus),
  };
}

function select({ state, data, expired }) {
  const signedIn = state === AUTH_STATE.AUTHENTICATED;
  return {
    anonymous: state === AUTH_STATE.ANONYMOUS,
    expired: Boolean(expired),
    failed: state === AUTH_STATE.ERROR,
    signedIn,
    email: (signedIn && data.accountEmail) || "",
    numberView: signedIn ? numberView(data) : null,
  };
}

function setText(element, key) {
  element.setAttribute("data-i18n", key);
  element.replaceChildren(t(key));
}

function drawNumber(view) {
  number = view.number;
  digits.textContent = number.replace(US_NUMBER, "+1 $1 $2 $3");
  row.hidden = !number;
  restingHint = view.hint ? t(view.hint) : "";
  showResting();
  status.textContent = view.ownStatus ? t(view.ownStatus) : view.status;
  status.hidden = Boolean(number);
  contact.hidden = !view.contact;
}

function draw(view) {
  signIn.hidden = !view.anonymous;
  setText(signInTitle, view.expired ? "konto.abgelaufenTitel" : "konto.anmeldenTitel");
  setText(signInText, view.expired ? "konto.abgelaufenText" : "konto.anmeldenText");
  failure.hidden = !view.failed;
  area.hidden = !view.signedIn;
  signOutButton.hidden = !view.signedIn;
  if (!view.signedIn) signOutFailed.hidden = true;
  email.textContent = view.email;
  if (view.numberView) drawNumber(view.numberView);
  else digits.textContent = "";
}

async function whileDisabled(pressed, action) {
  pressed.toggleAttribute("disabled", true);
  try {
    return await action();
  } finally {
    pressed.toggleAttribute("disabled", false);
  }
}

button.addEventListener("click", copyNumber);
retry.addEventListener("click", () => whileDisabled(retry, reload));
signOutButton.addEventListener("click", async () => {
  signOutFailed.hidden = true;
  signOutFailed.hidden = await whileDisabled(signOutButton, signOut);
});
section({ select, draw });
