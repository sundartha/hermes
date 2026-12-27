import {
  ApiError,
  AUTH_EVENT,
  AUTH_STATE,
  HTTP_UNAUTHORIZED,
  agentInfo,
  fetchBillingStatus,
  hasRunningSubscription,
  loadAuthState,
  logout,
  numberPollDelayMs,
  pollDelayMs,
} from "../../lib/api.js";
import { LANG_EVENT } from "../../lib/i18n.js";
import { PAYMENT_RETURN, currentPaymentReturn, rememberPaymentReturn, removePaymentReturnFromAddress } from "../../lib/payment-return.js";
import { LOGIN_URL, PAYMENT_PAGE_PATH } from "../../lib/routes.js";
import { rememberedWindow, windowFor } from "../../lib/window-intent.js";
import { gemerkteEinrichtung, kommtVomZahlungsdienst } from "../bezahlen/einrichtung.js";
import { wireSprachwahl } from "../sprachwahl.js";
import { ziehtUm } from "../umzug.js";
import { beiRueckkehrAusZwischenspeicher } from "../zurueck-taste.js";

const RECHECK_MIN_MS = 30_000;

export const PAYMENT = Object.freeze({ ARRIVED: "arrived", RUNNING: "running", ENDED: "ended" });

const openedForWindow = Boolean(windowFor(location.hash) || rememberedWindow() || kommtVomZahlungsdienst() || gemerkteEinrichtung());

let paymentReturn = currentPaymentReturn();
const awaitsPayment = () => paymentReturn === PAYMENT_RETURN.PENDING;

const sections = [];
let lastResult = null;
let latestRun = 0;
let pollTimer = null;
let pollAttempts = 0;
let lastRecheckAt = 0;

function needsPaymentPage({ state, data, payment }) {
  if (openedForWindow || payment) return false;
  if (state === AUTH_STATE.PENDING) return paymentReturn !== PAYMENT_RETURN.PAID;
  return state === AUTH_STATE.AUTHENTICATED && !hasRunningSubscription(data) && !agentInfo(data).number;
}

function drawer({ select, draw }) {
  let drawn = null;
  return (result) => {
    const data = select(result);
    const key = JSON.stringify([document.documentElement.lang, data]);
    if (key === drawn) return;
    drawn = key;
    draw(data);
  };
}

export function drawAll() {
  if (lastResult) sections.forEach((drawSection) => drawSection(lastResult));
}

export function section(spec) {
  sections.push(drawer(spec));
  drawAll();
}

document.addEventListener(AUTH_EVENT, (event) => {
  if (needsPaymentPage(event.detail)) {
    window.location.replace(PAYMENT_PAGE_PATH);
    return;
  }
  lastResult = event.detail;
  drawAll();
});

function publish(result) {
  document.dispatchEvent(new CustomEvent(AUTH_EVENT, { detail: result }));
}

const isPaid = ({ state, data }) => state === AUTH_STATE.AUTHENTICATED && data.subscription?.zustand === "aktiv";

async function loadPayment() {
  try {
    const { zustand } = await fetchBillingStatus();
    return { state: AUTH_STATE.PENDING, data: null, payment: zustand === "beendet" ? PAYMENT.ENDED : PAYMENT.RUNNING };
  } catch (err) {
    const signedOut = err instanceof ApiError && err.status === HTTP_UNAUTHORIZED;
    return { state: signedOut ? AUTH_STATE.ANONYMOUS : AUTH_STATE.ERROR, data: null };
  }
}

async function load() {
  const result = await loadAuthState();
  const signedIn = result.state === AUTH_STATE.AUTHENTICATED || result.state === AUTH_STATE.PENDING;
  return awaitsPayment() && signedIn && !isPaid(result) ? loadPayment() : result;
}

function goToSignIn() {
  if (paymentReturn) rememberPaymentReturn();
  window.location.replace(LOGIN_URL);
}

function receiveSignedOut(result) {
  const wasNeverSignedIn = !lastResult || lastResult.state === AUTH_STATE.ERROR;
  if (wasNeverSignedIn && awaitsPayment()) return publish({ ...result, payment: PAYMENT.ARRIVED });
  if (wasNeverSignedIn) return goToSignIn();
  if (lastResult.state !== AUTH_STATE.ANONYMOUS) publish({ ...result, expired: true });
}

function receive(result) {
  if (result.state === AUTH_STATE.ERROR && lastResult && lastResult.state !== AUTH_STATE.ERROR) return;
  if (result.state === AUTH_STATE.ANONYMOUS) return receiveSignedOut(result);
  if (isPaid(result)) {
    paymentReturn = null;
    removePaymentReturnFromAddress();
  }
  publish(result);
}

function supersede() {
  clearTimeout(pollTimer);
  latestRun += 1;
  return latestRun;
}

function nextPollMs(attempt) {
  const signedInAndWaiting = lastResult?.state === AUTH_STATE.PENDING && lastResult.payment;
  return signedInAndWaiting ? pollDelayMs(attempt) : numberPollDelayMs(lastResult?.data, attempt);
}

function schedulePoll() {
  const delay = nextPollMs(pollAttempts + 1);
  if (delay === null) {
    pollAttempts = 0;
    return;
  }
  if (document.visibilityState !== "visible") return;
  pollTimer = setTimeout(() => {
    pollAttempts += 1;
    reload();
  }, delay);
}

const domReady = new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));

export async function reload() {
  const run = supersede();
  const result = await load();
  await domReady;
  if (run !== latestRun) return;
  receive({ ...result, loadedIn: run });
  schedulePoll();
}

export function updateAccount(changes) {
  if (lastResult?.state !== AUTH_STATE.AUTHENTICATED) return;
  supersede();
  publish({ ...lastResult, data: { ...lastResult.data, ...changes } });
  schedulePoll();
}

export async function signOut() {
  let logoutUrl;
  try {
    logoutUrl = await logout();
  } catch (err) {
    if (!(err instanceof ApiError && err.status === HTTP_UNAUTHORIZED)) return false;
    await reload();
    return true;
  }
  supersede();
  publish({ state: AUTH_STATE.ANONYMOUS, data: null });
  window.location.replace(logoutUrl || LOGIN_URL);
  return true;
}

function checkOnReturn() {
  if (document.visibilityState !== "visible") {
    clearTimeout(pollTimer);
    return;
  }
  const waiting = awaitsPayment() || lastResult?.state === AUTH_STATE.PENDING || nextPollMs(1) !== null;
  const checkedRecently = Date.now() - lastRecheckAt < RECHECK_MIN_MS;
  if (!waiting && (checkedRecently || lastResult?.state !== AUTH_STATE.AUTHENTICATED)) return;
  lastRecheckAt = Date.now();
  reload();
}

function keepPaymentReturnForSignIn({ target }) {
  if (paymentReturn && target.closest(`a[href="${LOGIN_URL}"]`)) rememberPaymentReturn();
}

function start() {
  document.addEventListener("click", keepPaymentReturnForSignIn);
  document.addEventListener("visibilitychange", checkOnReturn);
  beiRueckkehrAusZwischenspeicher(checkOnReturn);
  wireSprachwahl(drawAll);
  document.addEventListener(LANG_EVENT, reload);
  reload();
}

if (!ziehtUm()) start();
