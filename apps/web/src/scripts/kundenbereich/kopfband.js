import { AUTH_STATE, agentInfo, callsFrom } from "../../lib/api.js";
import { fuelleText, t } from "../../lib/i18n.js";
import { nobodyAnswers } from "./karte.js";
import { reload, section, signOut } from "./sitzung.js";

const byId = (id) => document.getElementById(id);
const signIn = byId("kb-anmelden");
const signInTitle = byId("kb-anmelden-titel");
const signInText = byId("kb-anmelden-text");
const failure = byId("kb-fehler");
const retry = byId("kb-nochmal");
const email = byId("kb-email");
const signOutButton = byId("kb-abmelden");
const signOutFailed = byId("kb-abmelden-fehler");
const title = byId("kb-titel");

function titleKey(data) {
  if (callsFrom(data).length) return "konto.titel";
  const ready = data.subscription?.zustand === "aktiv" && agentInfo(data).number && !nobodyAnswers(data);
  return ready ? "konto.titelBereit" : "konto.titelWillkommen";
}

function select({ state, data, expired }) {
  const signedIn = state === AUTH_STATE.AUTHENTICATED;
  return {
    anonymous: state === AUTH_STATE.ANONYMOUS,
    expired: Boolean(expired),
    failed: state === AUTH_STATE.ERROR,
    signedIn,
    email: (signedIn && data.accountEmail) || "",
    title: signedIn ? titleKey(data) : "",
  };
}

function setText(element, key) {
  element.setAttribute("data-i18n", key);
  element.replaceChildren(t(key));
}

function draw(view) {
  signIn.hidden = !view.anonymous;
  setText(signInTitle, view.expired ? "konto.abgelaufenTitel" : "konto.anmeldenTitel");
  setText(signInText, view.expired ? "konto.abgelaufenText" : "konto.anmeldenText");
  failure.hidden = !view.failed;
  title.hidden = !view.title;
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
