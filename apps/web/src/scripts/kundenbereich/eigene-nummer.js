import {
  ApiError,
  AUTH_STATE,
  ERROR_INVALID_PRIVATE_NUMBER,
  HTTP_UNAUTHORIZED,
  savePrivateNumber,
} from "../../lib/api.js";
import { t } from "../../lib/i18n.js";
import { wireSheet } from "./blatt.js";
import { drawAll, reload, section } from "./sitzung.js";

const GOOD_NOTES = Object.freeze(["konto.gespeichert", "konto.entfernt"]);

const byId = (id) => document.getElementById(id);
const shownInCard = byId("kb-handy-wert");
const opener = byId("kb-handy-oeffnen");
const sheet = byId("kb-handy");
const sheetBody = byId("kb-handy-rumpf");
const drawer = wireSheet("kb-handy");
const saved = byId("kb-eigene-stand");
const shownMask = byId("kb-eigene-maske");
const change = byId("kb-eigene-aendern");
const remove = byId("kb-eigene-entfernen");
const form = byId("kb-eigene-form");
const field = byId("kb-eigene-feld");
const submit = byId("kb-eigene-speichern");
const cancel = byId("kb-eigene-abbrechen");
const note = byId("kb-eigene-hinweis");

let latestLoad = null;
let staleSinceSave = null;
let editing = false;
let sending = false;
let noteKey = "";

function select({ state, data, loadedIn }) {
  if (state !== AUTH_STATE.AUTHENTICATED) return null;
  latestLoad = loadedIn;
  const sinceSaved = staleSinceSave?.loadedIn === loadedIn ? staleSinceSave : null;
  const mask = sinceSaved ? "" : data.privateNumber || "";
  const stored = sinceSaved ? sinceSaved.stored : Boolean(mask);
  return { mask, stored, editing, sending, noteKey };
}

function forget() {
  editing = false;
  noteKey = "";
  form.reset();
  shownMask.textContent = "";
  shownInCard.textContent = "";
  if (sheet.open) drawer.shut();
}

function draw(view) {
  if (!view) return forget();
  shownInCard.textContent = view.stored ? view.mask : t("konto.handyKeins");
  opener.textContent = t(view.stored ? "konto.aendern" : "konto.eintragen");
  const asking = view.editing || !view.stored;
  form.hidden = !asking;
  saved.hidden = asking;
  cancel.hidden = !view.stored;
  submit.textContent = t(view.stored ? "konto.ersetzen" : "konto.speichern");
  shownMask.textContent = view.mask;
  for (const button of [change, remove, submit, cancel]) button.disabled = view.sending;
  note.textContent = view.noteKey ? t(view.noteKey) : "";
  note.hidden = !view.noteKey;
  note.classList.toggle("ist-fehler", !GOOD_NOTES.includes(view.noteKey));
}

function show(key) {
  noteKey = key;
  drawAll();
}

function edit(on) {
  editing = on;
  form.reset();
  show("");
}

async function send(number, failedKey) {
  sending = true;
  show("");
  try {
    const { hasPrivateNumber } = await savePrivateNumber(number);
    staleSinceSave = { loadedIn: latestLoad, stored: hasPrivateNumber };
    sending = false;
    edit(false);
    show(number ? "konto.gespeichert" : "konto.entfernt");
    reload();
  } catch (err) {
    sending = false;
    show(err.code === ERROR_INVALID_PRIVATE_NUMBER ? "konto.nrUngueltig" : failedKey);
    if (err instanceof ApiError && err.status === HTTP_UNAUTHORIZED) reload();
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (sending) return;
  if (!field.value.trim()) return show("konto.nrFehlt");
  send(field.value, "konto.nichtGespeichert");
});
change.addEventListener("click", () => {
  edit(true);
  field.focus();
});
cancel.addEventListener("click", () => edit(false));
remove.addEventListener("click", () => send("", "konto.nichtEntfernt"));
opener.addEventListener("click", () => {
  drawer.open();
  sheetBody.scrollTop = 0;
});
sheet.addEventListener("close", () => {
  if (!sending) edit(false);
  opener.focus({ preventScroll: true });
});
section({ select, draw });
