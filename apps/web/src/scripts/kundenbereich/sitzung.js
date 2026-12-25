import { AUTH_EVENT, AUTH_STATE, agentInfo, loadAuthState } from "../../lib/api.js";
import { PAYMENT_PAGE_PATH } from "../../lib/routes.js";
import { showsPortalLink } from "../../lib/subscribe.js";
import { wireSprachwahl } from "../sprachwahl.js";

const sections = [];
let lastResult = null;
let latestRun = 0;

export function hasRunningSubscription(data) {
  return showsPortalLink(data?.subscription?.zustand);
}

function needsPaymentPage({ state, data }) {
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

function drawAll() {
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

const domReady = new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));

async function refresh() {
  latestRun += 1;
  const run = latestRun;
  const result = await loadAuthState();
  await domReady;
  if (run !== latestRun) return;
  document.dispatchEvent(new CustomEvent(AUTH_EVENT, { detail: result }));
}

wireSprachwahl(drawAll);
refresh();
