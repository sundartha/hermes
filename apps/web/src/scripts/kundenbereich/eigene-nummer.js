import { renderSVG } from "uqr";
import {
  ApiError,
  AUTH_STATE,
  HTTP_CONFLICT,
  HTTP_UNAUTHORIZED,
  agentInfo,
  confirmPhone,
  connectPhone,
  removePhone,
  shownNumber,
} from "../../lib/api.js";
import { HANDY_ANSICHT, handyAnsicht } from "../../lib/handy-ansicht.js";
import { fuelleText, t } from "../../lib/i18n.js";
import { wireSheet } from "./blatt.js";
import { drawAll, reload, section, updateAccount } from "./sitzung.js";

const REMOVED = "konto.entfernt";
const FAILED = "konto.eigeneFehler";
const OUTDATED = Object.freeze([HTTP_UNAUTHORIZED, HTTP_CONFLICT]);

const byId = (id) => document.getElementById(id);
const shownInCard = byId("kb-handy-wert");
const opener = byId("kb-handy-oeffnen");
const sheet = byId("kb-handy");
const sheetBody = byId("kb-handy-rumpf");
const drawer = wireSheet("kb-handy");
const field = byId("kb-eigene");
const announcement = byId("kb-eigene-ansage");
const sentence = byId("kb-eigene-satz");
const bigNumber = byId("kb-eigene-nummer");
const qrCode = byId("kb-eigene-qr");
const connect = byId("kb-eigene-verbinden");
const call = byId("kb-eigene-anrufen");
const yes = byId("kb-eigene-ja");
const no = byId("kb-eigene-nein");
const again = byId("kb-eigene-nochmal");
const change = byId("kb-eigene-aendern");
const remove = byId("kb-eigene-entfernen");
const hint = byId("kb-eigene-hinweis");
const controls = [connect, call, yes, no, again, change, remove];

const canCall = /iPhone|Android.*Mobile/.test(navigator.userAgent);

const QUIET_ZONE = 4;

const callLink = (hermesNummer) => `tel:${hermesNummer}`;
const qrPicture = (text) => `data:image/svg+xml,${encodeURIComponent(renderSVG(text, { border: QUIET_ZONE }))}`;

const WAITING = {
  sentence: "konto.eigeneAnrufen",
  number: ({ hermesNummer }) => (canCall ? "" : shownNumber(hermesNummer)),
  scannable: !canCall,
  controls: () => (canCall ? [call] : []),
};
const VIEWS = {
  [HANDY_ANSICHT.NICHT_VERBUNDEN]: {
    sentence: "konto.eigeneKeine",
    number: () => "",
    controls: ({ hermesNummer }) => (hermesNummer ? [connect] : []),
  },
  [HANDY_ANSICHT.WARTET]: WAITING,
  [HANDY_ANSICHT.UNTERDRUECKT]: { ...WAITING, sentence: "konto.eigeneUnterdrueckt" },
  [HANDY_ANSICHT.GESEHEN]: { sentence: "konto.eigeneFrage", number: ({ seen }) => seen, controls: () => [yes, no] },
  [HANDY_ANSICHT.ABGELAUFEN]: { sentence: "konto.eigeneZeitUm", number: () => "", controls: () => [again] },
  [HANDY_ANSICHT.VERBUNDEN]: {
    sentence: "konto.eigeneVerbunden",
    number: () => "",
    controls: ({ hermesNummer }) => (hermesNummer ? [change, remove] : [remove]),
  },
};

let phone = null;
let phoneKey = "";
let connecting = null;
let sending = false;
let note = null;

function select({ state, data }) {
  trackConnecting(state === AUTH_STATE.AUTHENTICATED ? data : null);
  phone = state === AUTH_STATE.AUTHENTICATED ? phoneFrom(data) : null;
  phoneKey = JSON.stringify(phone);
  if (note?.phoneKey !== phoneKey) note = null;
  return phone && { ...phone, sending, noteKey: note?.key ?? "" };
}

function trackConnecting(data) {
  if (!data) connecting = null;
  else if (data.handyFenster) connecting = { confirmed: false, ...connecting, storedNumber: data.privateNumber };
  else if (!sending && !timeIsUp(data)) connecting = null;
}

const timeIsUp = ({ privateNumber, handyFenster }) =>
  Boolean(connecting) && !handyFenster && !connecting.confirmed && connecting.storedNumber === privateNumber;

function phoneFrom(data) {
  const { agent, privateNumber, handyFenster } = data;
  const hermesNummer = agentInfo({ agent }).number;
  return {
    ansicht: handyAnsicht({ hermesNummer, privateNumber, handyFenster, abgelaufen: timeIsUp(data) }),
    hermesNummer,
    mask: privateNumber || "",
    seen: handyFenster?.nummer || "",
  };
}

function showQrCode(text) {
  qrCode.hidden = !text;
  if (text) qrCode.src = qrPicture(text);
  else qrCode.removeAttribute("src");
}

function forget() {
  for (const node of [shownInCard, sentence, bigNumber, call, hint]) node.textContent = "";
  call.removeAttribute("href");
  delete field.dataset.handyAnsicht;
  showQrCode("");
  if (sheet.open) drawer.shut();
}

function showControls(visible) {
  const focused = document.activeElement;
  for (const control of controls) control.hidden = !visible.includes(control);
  if (controls.includes(focused) && focused.hidden) (visible[0] ?? announcement).focus();
}

function draw(view) {
  if (!view) return forget();
  shownInCard.textContent = view.mask || t("konto.handyKeins");
  opener.textContent = t(view.mask ? "konto.aendern" : "konto.handyVerbinden");
  const shown = VIEWS[view.ansicht];
  field.dataset.handyAnsicht = view.ansicht;
  fuelleText(sentence, shown.sentence, { nummer: view.mask });
  bigNumber.textContent = shown.number(view);
  bigNumber.hidden = !bigNumber.textContent;
  showQrCode(shown.scannable ? callLink(view.hermesNummer) : "");
  fuelleText(call, "konto.eigeneWaehlen", { nummer: shownNumber(view.hermesNummer) });
  call.href = callLink(view.hermesNummer);
  showControls(shown.controls(view));
  for (const control of controls) control.setAttribute("aria-disabled", String(view.sending));
  hint.textContent = view.noteKey ? t(view.noteKey) : "";
  hint.classList.toggle("ist-fehler", view.noteKey !== REMOVED);
}

function showNote(key, belongsTo) {
  note = { key, phoneKey: belongsTo };
  drawAll();
}

async function send(request, { doneKey, failedKey = FAILED } = {}) {
  if (sending) return;
  const before = phoneKey;
  sending = true;
  note = null;
  drawAll();
  try {
    const changes = await request();
    sending = false;
    updateAccount(changes);
    if (doneKey) showNote(doneKey, phoneKey);
  } catch (err) {
    if (err instanceof ApiError && OUTDATED.includes(err.status)) await reload();
    sending = false;
    showNote(failedKey, before);
  }
}

async function openWindow() {
  await connectPhone();
  connecting = null;
  return { handyFenster: { stand: HANDY_ANSICHT.WARTET, nummer: null } };
}

async function confirmSeen() {
  connecting.confirmed = true;
  try {
    const { privateNumber } = await confirmPhone(phone.seen);
    return { privateNumber, handyFenster: null };
  } catch (err) {
    if (connecting && err instanceof ApiError && err.status === HTTP_CONFLICT) connecting.confirmed = false;
    throw err;
  }
}

async function removeStored() {
  await removePhone();
  return { privateNumber: null, handyFenster: null };
}

for (const button of [connect, no, again, change]) button.addEventListener("click", () => send(openWindow));
yes.addEventListener("click", () => send(confirmSeen));
remove.addEventListener("click", () => send(removeStored, { doneKey: REMOVED, failedKey: "konto.nichtEntfernt" }));
opener.addEventListener("click", () => {
  drawer.open();
  sheetBody.scrollTop = 0;
});
sheet.addEventListener("close", () => {
  note = null;
  if (phone?.ansicht === HANDY_ANSICHT.ABGELAUFEN) connecting = null;
  drawAll();
  opener.focus({ preventScroll: true });
});
section({ select, draw });
