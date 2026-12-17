import { readFileSync } from "node:fs";
import { join } from "node:path";
import { argv, stdout } from "node:process";
import { pathToFileURL } from "node:url";
import { VirtualConsoleLogLevelEnum, Window } from "happy-dom";

export const SHELL_HTML = join("app", "index.html");

const ORIGIN = "https://app.hermes.test";
const STATE_PATH = "/api/self-service/state";
const BILLING_STATUS_PATH = "/api/self-service/billing/status";
const ASSET_PREFIX = "/_astro/";
const MAX_SETTLE_ROUNDS = 200;
const FIRST_ARGUMENT = 2;
const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_BLOCKED = 599;
const LANG_STORAGE_NAME = "hermes.lang.v2";
const SERVER_DEFAULT_LANG = "en";

export const NUMBER_SETUP_FEE_CENTS = 700;

export const PENDING_STATUS_LINES = Object.freeze({
  en: "Ended · No number · No minutes · Next: choose a new plan under Billing · Contact: kontakt@sundartha.com",
  de: "Beendet · Keine Nummer · Keine Minuten · Nächster Schritt: unter Abrechnung einen neuen Tarif wählen · Kontakt: kontakt@sundartha.com",
});

const PENDING_BILLING_STATUS = Object.freeze({
  hasCard: false,
  planSlug: null,
  status: "suspended",
  numberSetupFeeCents: NUMBER_SETUP_FEE_CENTS,
  currency: "eur",
});

function pendingBillingStatus(sprache) {
  const statusLine = PENDING_STATUS_LINES[sprache] ?? PENDING_STATUS_LINES[SERVER_DEFAULT_LANG];
  return { ...PENDING_BILLING_STATUS, statusLine };
}

function jsonResponse(window, status, body) {
  return new window.Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function interceptor(requests, scriptsRan) {
  return {
    async beforeAsyncRequest({ request, window }) {
      const url = new URL(request.url);
      requests.push(url.href);
      if (url.origin !== ORIGIN) return jsonResponse(window, HTTP_BLOCKED, { error: "extern" });
      if (url.pathname === STATE_PATH) {
        await scriptsRan;
        return jsonResponse(window, HTTP_FORBIDDEN, { error: "account_pending" });
      }
      if (url.pathname === BILLING_STATUS_PATH)
        return jsonResponse(window, HTTP_OK, pendingBillingStatus(url.searchParams.get("sprache")));
      if (!url.pathname.startsWith(ASSET_PREFIX))
        return jsonResponse(window, HTTP_NOT_FOUND, { error: "not_found" });
      return undefined;
    },
  };
}

function afterAll(scripts) {
  return Promise.all(
    scripts.map(
      (script) =>
        new Promise((resolve) => {
          script.addEventListener("load", resolve, { once: true });
          script.addEventListener("error", resolve, { once: true });
        }),
    ),
  );
}

function isDrawn(element) {
  for (let node = element; node; node = node.parentElement) {
    if (node.hidden) return false;
  }
  return true;
}

async function settle(window, ready) {
  for (let round = 0; round < MAX_SETTLE_ROUNDS; round += 1) {
    await window.happyDOM.waitUntilComplete();
    if (ready()) break;
  }
  await window.happyDOM.waitUntilComplete();
}

async function openPendingShell(dir, lang) {
  const requests = [];
  let releaseState;
  const scriptsRan = new Promise((resolve) => {
    releaseState = resolve;
  });
  const window = new Window({
    url: `${ORIGIN}/app/`,
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      navigation: {
        disableMainFrameNavigation: true,
        disableChildFrameNavigation: true,
        disableChildPageNavigation: true,
      },
      fetch: {
        interceptor: interceptor(requests, scriptsRan),
        virtualServers: [{ url: `${ORIGIN}/`, directory: dir }],
      },
    },
  });
  const errors = [];
  window.addEventListener("error", (event) => errors.push(String(event.error ?? event.message)));
  if (lang) window.localStorage.setItem(LANG_STORAGE_NAME, lang);
  try {
    window.document.write(readFileSync(join(dir, SHELL_HTML), "utf8"));
    const document = window.document;
    const modules = [...document.querySelectorAll('script[type="module"][src]')];
    if (modules.length === 0) throw new Error("Shell-Seite lädt keine Modul-Skripte");
    afterAll(modules).then(releaseState);
    const region = () => document.getElementById("region-pending");
    const statusQueries = () =>
      requests
        .map((href) => new URL(href))
        .filter((url) => url.pathname === BILLING_STATUS_PATH)
        .map((url) => url.search);
    const statusAsked = () => statusQueries().length > 0;
    await settle(window, () => region() !== null && isDrawn(region()) && statusAsked());
    for (const entry of window.happyDOM.virtualConsolePrinter.read()) {
      if (entry.level >= VirtualConsoleLogLevelEnum.error)
        errors.push(entry.message.map(String).join(" "));
    }
    const tiles = document.getElementById("pending-tiles");
    const skip = document.getElementById("pending-skip");
    return {
      pendingShown: region() ? isDrawn(region()) : false,
      billingStatusAsked: statusAsked(),
      billingStatusQueries: statusQueries(),
      pendingText: region() ? region().textContent.replace(/\s+/g, " ").trim() : "",
      tiles: tiles ? tiles.children.length : 0,
      tilesText: tiles ? tiles.textContent : "",
      skipShown: skip ? isDrawn(skip) : false,
      errors,
      external: requests.filter((href) => new URL(href).origin !== ORIGIN),
    };
  } finally {
    await window.happyDOM.close();
  }
}

if (import.meta.url === pathToFileURL(argv[1]).href) {
  const [dir, lang] = argv.slice(FIRST_ARGUMENT);
  stdout.write(JSON.stringify(await openPendingShell(dir, lang)));
}
