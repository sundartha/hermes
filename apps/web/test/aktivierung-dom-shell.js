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

export const NUMBER_SETUP_FEE_CENTS = 700;

const PENDING_BILLING_STATUS = Object.freeze({
  hasCard: false,
  planSlug: null,
  status: "suspended",
  numberSetupFeeCents: NUMBER_SETUP_FEE_CENTS,
  currency: "eur",
});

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
        return jsonResponse(window, HTTP_OK, PENDING_BILLING_STATUS);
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

async function openPendingShell(dir) {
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
  try {
    window.document.write(readFileSync(join(dir, SHELL_HTML), "utf8"));
    const document = window.document;
    const modules = [...document.querySelectorAll('script[type="module"][src]')];
    if (modules.length === 0) throw new Error("Shell-Seite lädt keine Modul-Skripte");
    afterAll(modules).then(releaseState);
    const region = () => document.getElementById("region-pending");
    const statusAsked = () =>
      requests.some((href) => new URL(href).pathname === BILLING_STATUS_PATH);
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
  const [dir] = argv.slice(FIRST_ARGUMENT);
  stdout.write(JSON.stringify(await openPendingShell(dir)));
}
