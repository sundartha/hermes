import { AUTH_STATE, agentInfo, quotaFrom } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { copyText } from "../gestaltung/kopieren.js";
import { section } from "./sitzung.js";

const FEEDBACK_MS = 1800;
const US_NUMBER = /^\+1(\d{3})(\d{3})(\d{4})$/;

const byId = (id) => document.getElementById(id);
const signIn = byId("kb-anmelden");
const email = byId("kb-email");
const area = byId("kb-nummer");
const digits = byId("kb-nummer-ziffern");
const button = byId("kb-nummer-kopieren");
const hint = byId("kb-nummer-hinweis");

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
  if (copied) button.textContent = t("konto.kopiert");
  hint.textContent = t(copied ? "konto.inAblage" : "konto.markiert");
  feedbackTimer = setTimeout(showResting, FEEDBACK_MS);
}

function answersCalls(data) {
  const quota = quotaFrom(data);
  return data.subscription?.zustand === "aktiv" && !(quota && quota.remainingMinutes <= 0);
}

function select({ state, data }) {
  const signedIn = state === AUTH_STATE.AUTHENTICATED;
  return {
    anonymous: state === AUTH_STATE.ANONYMOUS,
    signedIn,
    email: (signedIn && data.accountEmail) || "",
    number: signedIn ? agentInfo(data).number : "",
    answers: signedIn && answersCalls(data),
  };
}

function draw(view) {
  signIn.hidden = !view.anonymous;
  area.hidden = !view.signedIn;
  email.textContent = view.email;
  number = view.number;
  digits.textContent = number.replace(US_NUMBER, "+1 $1 $2 $3");
  button.hidden = !number;
  restingHint = number && view.answers ? t("konto.gehtRan") : "";
  showResting();
}

button.addEventListener("click", copyNumber);
section({ select, draw });
