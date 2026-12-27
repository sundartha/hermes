import { AUTH_STATE, agentInfo, quotaFrom, shownNumber } from "../../lib/api.js";
import { fuelleText, t } from "../../lib/i18n.js";
import { landName } from "../../lib/subscribe.js";
import { nummernstand } from "../gestaltung/nummernstand.js";
import { copyButton } from "./kopierknopf.js";
import { section } from "./sitzung.js";

const NOBODY_ANSWERS = Object.freeze(["konto.niemandZahlung", "konto.niemandZeit"]);
export const nobodyAnswers = (data) => NOBODY_ANSWERS.includes(answerKey(data));

const byId = (id) => document.getElementById(id);
const card = byId("kb-karte");
const digits = byId("kb-nummer-ziffern");
const country = byId("kb-nummer-land");
const button = byId("kb-nummer-kopieren");
const copy = copyButton({ button, hint: byId("kb-nummer-hinweis"), shown: digits, done: "konto.inAblage", marked: "konto.markiert" });
const status = byId("kb-nummer-stand");
const contact = byId("kb-nummer-kontakt");

const NO_NUMBER = Object.freeze({ number: "", country: "", hint: "", status: "", contact: false });

function answerKey(data) {
  const zustand = data.subscription?.zustand;
  if (zustand === "zahlung_offen") return "konto.niemandZahlung";
  const quota = quotaFrom(data);
  if (zustand !== "aktiv" || !quota) return "";
  return quota.remainingMinutes > 0 ? "konto.gehtRan" : "konto.niemandZeit";
}

function numberView(data) {
  const { number, numberCountry } = agentInfo(data);
  if (number) return { ...NO_NUMBER, number, country: numberCountry, hint: answerKey(data) };
  const stand = nummernstand(data);
  return { ...NO_NUMBER, status: stand.text, contact: stand.kontakt };
}

function drawCountry(code) {
  country.hidden = !code;
  if (code) fuelleText(country, "konto.nummerLand", { land: landName(code) });
  else country.textContent = "";
}

function draw(view) {
  card.hidden = !view;
  const { number, country: code, hint, status: sentence, contact: needsContact } = view ?? NO_NUMBER;
  digits.textContent = shownNumber(number);
  digits.hidden = !number;
  button.hidden = !number;
  drawCountry(code);
  copy.offer(number, hint ? t(hint) : "");
  status.textContent = sentence;
  status.hidden = !sentence;
  contact.hidden = !needsContact;
}

section({ select: ({ state, data }) => (state === AUTH_STATE.AUTHENTICATED ? numberView(data) : null), draw });
