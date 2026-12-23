import { readFileSync } from "node:fs";
import { join } from "node:path";
import { argv, stdout } from "node:process";
import { pathToFileURL } from "node:url";
import { VirtualConsoleLogLevelEnum, Window } from "happy-dom";

export const SHELL_HTML = join("app", "index.html");

const ORIGIN = "https://app.hermes.test";
const STATE_PATH = "/api/self-service/state";
const ASSET_PREFIX = "/_astro/";
const LANG_STORAGE_NAME = "hermes.lang.v2";
const SERVER_DEFAULT_LANG = "en";
const MAX_SETTLE_ROUNDS = 200;
const FIRST_ARGUMENT = 2;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_BLOCKED = 599;

function jsonResponse(window, status, body) {
  return new window.Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stateFor(scenario, sprache) {
  const statusLine = scenario.statusLines[sprache] ?? scenario.statusLines[SERVER_DEFAULT_LANG];
  return {
    hasCard: true,
    agent: { owner: "Probe", number: "+4930123456", numberStatus: "active" },
    statusLine,
    subscription: scenario.subscription,
    quota: null,
    calls: [],
  };
}

function interceptor(requests, scriptsRan, scenario) {
  return {
    async beforeAsyncRequest({ request, window }) {
      const url = new URL(request.url);
      requests.push(url.href);
      if (url.origin !== ORIGIN) return jsonResponse(window, HTTP_BLOCKED, { error: "extern" });
      if (url.pathname === STATE_PATH) {
        await scriptsRan;
        return jsonResponse(window, HTTP_OK, stateFor(scenario, url.searchParams.get("sprache")));
      }
      if (!url.pathname.startsWith(ASSET_PREFIX)) return jsonResponse(window, HTTP_NOT_FOUND, { error: "not_found" });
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

function linkView(element) {
  return {
    shown: element ? isDrawn(element) : false,
    text: element ? element.textContent.trim() : null,
    href: element ? element.getAttribute("href") : null,
  };
}

function plainText(element) {
  return element ? element.textContent.replace(/\s+/g, " ").trim() : null;
}

async function settle(window, ready) {
  for (let round = 0; round < MAX_SETTLE_ROUNDS; round += 1) {
    await window.happyDOM.waitUntilComplete();
    if (ready()) break;
  }
  await window.happyDOM.waitUntilComplete();
}

function newWindow({ dir, target, scenario }, requests, scriptsRan) {
  return new Window({
    url: `${ORIGIN}${target}`,
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      navigation: {
        disableMainFrameNavigation: true,
        disableChildFrameNavigation: true,
        disableChildPageNavigation: true,
      },
      fetch: {
        interceptor: interceptor(requests, scriptsRan, scenario),
        virtualServers: [{ url: `${ORIGIN}/`, directory: dir }],
      },
    },
  });
}

async function openBillingCard({ dir, target, lang, scenario }) {
  const requests = [];
  const assigned = [];
  let releaseState;
  const scriptsRan = new Promise((resolve) => {
    releaseState = resolve;
  });
  const window = newWindow({ dir, target, scenario }, requests, scriptsRan);
  const errors = [];
  window.addEventListener("error", (event) => errors.push(String(event.error ?? event.message)));
  window.location.assign = (url) => assigned.push(String(url));
  window.localStorage.setItem(LANG_STORAGE_NAME, lang);
  try {
    window.document.write(readFileSync(join(dir, SHELL_HTML), "utf8"));
    const document = window.document;
    const modules = [...document.querySelectorAll('script[type="module"][src]')];
    if (modules.length === 0) throw new Error("Shell-Seite lädt keine Modul-Skripte");
    afterAll(modules).then(releaseState);
    const card = () => document.getElementById("billing-card");
    const drawn = () => card() !== null && isDrawn(card());
    await settle(window, () => drawn() && (!scenario.waitForAssign || assigned.length > 0));
    for (const entry of window.happyDOM.virtualConsolePrinter.read()) {
      if (entry.level >= VirtualConsoleLogLevelEnum.error) errors.push(entry.message.map(String).join(" "));
    }
    const tiles = document.getElementById("sub-tiles");
    return {
      cardShown: drawn(),
      statusText: plainText(document.querySelector("#billing-card .billing-status")),
      portal: linkView(document.getElementById("billing-portal")),
      switchPro: linkView(document.getElementById("billing-switch-pro")),
      cancel: linkView(document.getElementById("cancel-link")),
      tilesShown: tiles ? isDrawn(tiles) && tiles.children.length > 0 : false,
      stateQueries: requests
        .map((href) => new URL(href))
        .filter((url) => url.pathname === STATE_PATH)
        .map((url) => url.search),
      assigned,
      errors,
      external: requests.filter((href) => new URL(href).origin !== ORIGIN),
    };
  } finally {
    await window.happyDOM.close();
  }
}

if (import.meta.url === pathToFileURL(argv[1]).href) {
  const [dir, target, lang, scenario] = argv.slice(FIRST_ARGUMENT);
  stdout.write(JSON.stringify(await openBillingCard({ dir, target, lang, scenario: JSON.parse(scenario) })));
}
