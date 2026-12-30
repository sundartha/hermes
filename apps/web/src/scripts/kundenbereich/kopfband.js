import { AUTH_STATE, agentInfo, callsFrom } from "../../lib/api.js";
import { fuelleText } from "../../lib/i18n.js";
import { nobodyAnswers } from "./karte.js";
import { reload, section, signOut } from "./sitzung.js";

const byId = (id) => document.getElementById(id);
const expiredNotice = byId("kb-abgelaufen");
const notActivated = byId("kb-nicht-frei");
const failure = byId("kb-fehler");
const retry = byId("kb-nochmal");
const email = byId("kb-email");
const signOutButton = byId("kb-abmelden");
const signOutFailed = byId("kb-abmelden-fehler");
const title = byId("kb-titel");

const WELCOME = "konto.titelWillkommen";

function titleKey(data) {
  if (callsFrom(data).length) return "konto.titel";
  const ready = data.subscription?.zustand === "aktiv" && agentInfo(data).number && !nobodyAnswers(data);
  return ready ? "konto.titelBereit" : WELCOME;
}

function select({ state, data, expired, payment }) {
  const signedIn = state === AUTH_STATE.AUTHENTICATED;
  return {
    expired: Boolean(expired),
    notActivated: state === AUTH_STATE.PENDING && !payment,
    failed: state === AUTH_STATE.ERROR,
    signedIn,
    email: (signedIn && data.accountEmail) || "",
    title: signedIn ? titleKey(data) : "",
  };
}

function draw(view) {
  expiredNotice.hidden = !view.expired;
  notActivated.hidden = !view.notActivated;
  failure.hidden = !view.failed;
  title.hidden = !view.title;
  title.classList.toggle("ist-lang", view.title === WELCOME);
  if (view.title) fuelleText(title, view.title, {});
  signOutButton.hidden = !view.signedIn;
  if (!view.signedIn) signOutFailed.hidden = true;
  email.textContent = view.email;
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
