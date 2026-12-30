import {
  CONSENT_CATEGORIES,
  CONSENT_VERSION,
  afterLogAttempt,
  buildConsent,
  firstUnlogged,
  logPayload,
  needsReload,
  newConsentId,
  shouldPrompt,
} from "./consent-core.js";
import { cleanPayload } from "./statistik-core.js";

const KEY = "hermes.consent";
const LOG_TYPE = "text/plain";
const LOG_TIMEOUT_MS = 10_000;
const RELOAD_WAIT_MS = 2_000;
const GATED_SELECTOR = 'script[type="text/plain"][data-consent]';

function readConsent() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== CONSENT_VERSION) return null;
    return parsed;
  } catch {
    return null;
  }
}

function storeConsent(consent) {
  try {
    localStorage.setItem(KEY, JSON.stringify(consent));
    return true;
  } catch {
    return false;
  }
}

const CONTROL_ATTRS = new Set(["type", "data-consent", "data-src", "data-consent-done"]);

function activateScripts(consent) {
  const blocked = document.querySelectorAll(GATED_SELECTOR);
  for (const el of blocked) {
    const category = el.dataset.consent;
    if (!consent[category] || el.dataset.consentDone === "1" || !el.dataset.src) continue;
    const script = document.createElement("script");
    for (const attr of el.attributes) {
      if (!CONTROL_ATTRS.has(attr.name)) script.setAttribute(attr.name, attr.value);
    }
    script.src = el.dataset.src;
    el.dataset.consentDone = "1";
    el.after(script);
  }
}

function activatedCategories() {
  const running = new Set();
  for (const el of document.querySelectorAll(GATED_SELECTOR)) {
    if (el.dataset.consentDone === "1") running.add(el.dataset.consent);
  }
  return running;
}

async function send(decision) {
  const url = root ? root.dataset.consentLog : "";
  if (!url) return false;
  try {
    const answer = await fetch(url, {
      method: "POST",
      headers: { "content-type": LOG_TYPE },
      body: JSON.stringify(logPayload(decision)),
      credentials: "omit",
      keepalive: true,
      signal: AbortSignal.timeout(LOG_TIMEOUT_MS),
    });
    return answer.ok;
  } catch {
    return false;
  }
}

function noteAttempt(decision, arrived) {
  const latest = readConsent();
  if (firstUnlogged(latest)?.ts !== decision.ts) return false;
  return storeConsent(afterLogAttempt(latest, { arrived }));
}

async function sendUnlogged() {
  const decision = firstUnlogged(readConsent());
  if (!decision) return;
  const arrived = await send(decision);
  const noted = noteAttempt(decision, arrived);
  if (arrived && noted) await sendUnlogged();
}

let logging = Promise.resolve();

function logUnlogged() {
  logging = logging.then(sendUnlogged);
  return logging;
}

function announce(consent) {
  activateScripts(consent);
  document.dispatchEvent(new CustomEvent("hermes:consent", { detail: consent }));
}

const root = document.querySelector("[data-consent-root]");
const prefs = root ? root.querySelector("[data-consent-prefs]") : null;
const toggles = root ? [...root.querySelectorAll("[data-consent-cat]")] : [];
const card = root ? root.querySelector(".consent__card") : null;
const home = root ? root.parentElement : null;
const slot = document.querySelector("[data-consent-platz]");
let lastFocus = null;

function isOpen() {
  return Boolean(root) && !root.hidden;
}

function showPrefs(visible) {
  if (!root || !prefs) return;
  prefs.hidden = !visible;
  root.setAttribute("data-prefs", visible ? "1" : "0");
  const toggle = root.querySelector('[data-consent-action="prefs"]');
  if (toggle) toggle.setAttribute("aria-expanded", String(visible));
}

function syncToggles(consent) {
  for (const input of toggles) {
    input.checked = Boolean(consent && consent[input.dataset.consentCat]);
  }
}

function place(parent, form) {
  if (root.parentElement !== parent) parent.append(root);
  root.dataset.form = form;
}

function ask() {
  place(slot ?? home, "streifen");
  showPrefs(false);
  root.hidden = false;
}

function openSettingsHere() {
  lastFocus = document.activeElement;
  syncToggles(readConsent());
  showPrefs(true);
  root.hidden = false;
  card.focus({ preventScroll: true });
}

function openSettings() {
  if (!root) return;
  place(home, "fuss");
  openSettingsHere();
  root.scrollIntoView({ block: "end" });
}

function close() {
  if (!root) return;
  if (readConsent()) {
    root.hidden = true;
    showPrefs(false);
  } else ask();
  if (lastFocus && typeof lastFocus.focus === "function") {
    lastFocus.focus({ preventScroll: true });
  }
  lastFocus = null;
}

function decide(choice) {
  const previous = readConsent();
  const consent = buildConsent({ choice, previous, id: newConsentId(crypto), now: new Date() });
  const logged = storeConsent(consent) ? logUnlogged() : send(consent);
  close();
  if (needsReload({ previous, next: consent, activated: activatedCategories() })) {
    const waited = new Promise((resolve) => setTimeout(resolve, RELOAD_WAIT_MS));
    void Promise.race([logged, waited]).then(() => window.location.reload());
    return;
  }
  announce(consent);
}

function choiceFromToggles() {
  const choice = {};
  for (const input of toggles) choice[input.dataset.consentCat] = input.checked;
  return choice;
}

function wire() {
  if (!root) return;
  root.addEventListener("click", (event) => {
    const button = event.target.closest("[data-consent-action]");
    if (!button) return;
    const action = button.dataset.consentAction;
    if (action === "all") {
      const all = {};
      for (const category of CONSENT_CATEGORIES) all[category] = true;
      decide(all);
    } else if (action === "necessary") {
      decide({});
    } else if (action === "save") {
      decide(choiceFromToggles());
    } else if (action === "prefs") {
      openSettingsHere();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isOpen() && !prefs.hidden) close();
  });

  for (const el of document.querySelectorAll("[data-consent-open]")) {
    el.addEventListener("click", (event) => {
      event.preventDefault();
      openSettings();
    });
  }
}

function init() {
  if (!root) return;
  wire();
  const consent = readConsent();
  if (consent) {
    announce(consent);
    void logUnlogged();
  } else if (shouldPrompt({ consent })) {
    ask();
  }
}

window.hermesStatistik = (_type, payload) => cleanPayload(payload, window.location.origin);

window.hermesConsent = {
  get: readConsent,
  open: openSettings,
};

init();
