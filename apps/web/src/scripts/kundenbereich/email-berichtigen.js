import { ApiError, AUTH_STATE, HTTP_UNAUTHORIZED, changeAccountEmail } from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { wireSheet } from "./blatt.js";
import { drawAll, reload, section, updateAccount } from "./sitzung.js";

const REJECTIONS = Object.freeze({
  account_exists: "nummer.kontoDa",
  email_confirmed: "nummer.bestaetigt",
  email_invalid: "nummer.mailFehlt",
});

const byId = (id) => document.getElementById(id);
const row = byId("kb-email-zeile");
const shown = byId("kb-email-wert");
const opener = byId("kb-email-oeffnen");
const sheet = byId("kb-email-fenster");
const drawer = wireSheet("kb-email-fenster");
const form = byId("kb-email-form");
const field = byId("kb-email-feld");
const submit = byId("kb-email-speichern");
const failure = byId("kb-email-fehler");

let sending = false;
let failureKey = "";

function select({ state, data }) {
  if (state !== AUTH_STATE.AUTHENTICATED) return null;
  return { email: (data.emailBerichtigbar && data.accountEmail) || "", sending, failureKey };
}

function forget() {
  failureKey = "";
  form.reset();
  if (sheet.open) drawer.shut();
}

function showEmail(email) {
  const at = email.lastIndexOf("@");
  const domain = document.createElement("span");
  domain.textContent = email.slice(at);
  shown.replaceChildren(email.slice(0, at), domain);
}

function draw(view) {
  row.hidden = !view?.email;
  showEmail(view?.email ?? "");
  submit.disabled = Boolean(view?.sending);
  failure.textContent = view?.failureKey ? t(view.failureKey) : "";
  if (!view) forget();
}

function show(key) {
  failureKey = key;
  drawAll();
}

async function save(typed) {
  sending = true;
  show("");
  try {
    const { email } = await changeAccountEmail(typed);
    sending = false;
    updateAccount({ accountEmail: email });
    drawAll();
    if (sheet.open) drawer.shut();
  } catch (err) {
    if (err instanceof ApiError && err.status === HTTP_UNAUTHORIZED) await reload();
    sending = false;
    show(REJECTIONS[err.code] ?? "nummer.nichtGeklappt");
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (sending) return;
  if (field.value && field.validity.valid) return save(field.value);
  show("nummer.mailFehlt");
  field.focus();
});
opener.addEventListener("click", () => {
  if (!failureKey) field.value = shown.textContent;
  drawer.open();
  field.focus();
  field.select();
});
sheet.addEventListener("close", () => {
  if (!sending) show("");
  opener.focus({ preventScroll: true });
});
section({ select, draw });
