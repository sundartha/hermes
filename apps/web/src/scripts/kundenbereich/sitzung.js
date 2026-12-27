import {
  ApiError,
  AUTH_EVENT,
  AUTH_STATE,
  HTTP_UNAUTHORIZED,
  agentInfo,
  hasRunningSubscription,
  loadAuthState,
  logout,
  numberPollDelayMs,
} from "../../lib/api.js";
import { LANG_EVENT } from "../../lib/i18n.js";
import { LOGIN_URL, PAYMENT_PAGE_PATH } from "../../lib/routes.js";
import { rememberedWindow, windowFor } from "../../lib/window-intent.js";
import { gemerkteEinrichtung, kommtVomZahlungsdienst } from "../bezahlen/einrichtung.js";
import { wireSprachwahl } from "../sprachwahl.js";
import { ziehtUm } from "../umzug.js";
import { beiRueckkehrAusZwischenspeicher } from "../zurueck-taste.js";

const RECHECK_MIN_MS = 30_000;

const openedForWindow = Boolean(windowFor(location.hash) || rememberedWindow() || kommtVomZahlungsdienst() || gemerkteEinrichtung());

const sections = [];
let lastResult = null;
let latestRun = 0;
let pollTimer = null;
let pollAttempts = 0;
let lastRecheckAt = 0;

function needsPaymentPage({ state, data }) {
  if (openedForWindow) return false;
  if (state === AUTH_STATE.PENDING) return true;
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

function receive(result) {
  if (result.state === AUTH_STATE.ERROR && lastResult && lastResult.state !== AUTH_STATE.ERROR) return;
  if (result.state !== AUTH_STATE.ANONYMOUS) return publish(result);
  if (!lastResult || lastResult.state === AUTH_STATE.ERROR) return window.location.replace(LOGIN_URL);
  if (lastResult.state !== AUTH_STATE.ANONYMOUS) publish({ ...result, expired: true });
}

function supersede() {
  clearTimeout(pollTimer);
  latestRun += 1;
  return latestRun;
}

function schedulePoll() {
  const delay = numberPollDelayMs(lastResult?.data, pollAttempts + 1);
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
  const result = await loadAuthState();
  await domReady;
  if (run !== latestRun) return;
  receive(result);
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
  if (lastResult?.state !== AUTH_STATE.AUTHENTICATED) return;
  const waitingForNumber = numberPollDelayMs(lastResult.data, 1) !== null;
  if (!waitingForNumber && Date.now() - lastRecheckAt < RECHECK_MIN_MS) return;
  lastRecheckAt = Date.now();
  reload();
}

function start() {
  document.addEventListener("visibilitychange", checkOnReturn);
  beiRueckkehrAusZwischenspeicher(checkOnReturn);
  wireSprachwahl(drawAll);
  document.addEventListener(LANG_EVENT, reload);
  reload();
}

if (!ziehtUm()) start();
