import { AUTH_STATE, agentInfo, quotaFrom, shownNumber } from "../../lib/api.js";
import { fuelleText, t } from "../../lib/i18n.js";
import { landName } from "../../lib/subscribe.js";
import { nummernstand } from "../gestaltung/nummernstand.js";
import { copyButton } from "./kopierknopf.js";
import { reload, section, signOut } from "./sitzung.js";

const NOBODY_ANSWERS = Object.freeze(["konto.niemandZahlung", "konto.niemandZeit"]);
export const nobodyAnswers = (data) => NOBODY_ANSWERS.includes(answerKey(data));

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
const country = byId("kb-nummer-land");
const button = byId("kb-nummer-kopieren");
const copy = copyButton({ button, hint: byId("kb-nummer-hinweis"), shown: digits, done: "konto.inAblage", marked: "konto.markiert" });
const status = byId("kb-nummer-stand");
const contact = byId("kb-nummer-kontakt");

function answerKey(data) {
  const zustand = data.subscription?.zustand;
  if (zustand === "zahlung_offen") return "konto.niemandZahlung";
  const quota = quotaFrom(data);
  if (zustand !== "aktiv" || !quota) return "";
  return quota.remainingMinutes > 0 ? "konto.gehtRan" : "konto.niemandZeit";
}

function numberView(data) {
  const { number: active, numberCountry } = agentInfo(data);
  if (active) return { number: active, country: numberCountry, hint: answerKey(data), status: "", contact: false };
  const stand = nummernstand(data);
  return { number: "", country: "", hint: "", status: stand.text, contact: stand.kontakt };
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

function drawCountry(code) {
  country.hidden = !code;
  if (code) fuelleText(country, "konto.nummerLand", { land: landName(code) });
  else country.textContent = "";
}

function drawNumber(view) {
  const { number } = view;
  digits.textContent = shownNumber(number);
  row.hidden = !number;
  drawCountry(view.country);
  copy.offer(number, view.hint ? t(view.hint) : "");
  status.textContent = view.status;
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
  else {
    digits.textContent = "";
    drawCountry("");
  }
}

async function whileDisabled(pressed, action) {
  pressed.toggleAttribute("disabled", true);
  try {
    return await action();
  } finally {
    pressed.toggleAttribute("disabled", false);
  }
}

retry.addEventListener("click", () => whileDisabled(retry, reload));
signOutButton.addEventListener("click", async () => {
  signOutFailed.hidden = true;
  signOutFailed.hidden = await whileDisabled(signOutButton, signOut);
});
section({ select, draw });
