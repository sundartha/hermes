import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { Window } from "happy-dom";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";

const ORIGIN = "http://sundartha.com";
const ENDPOINT = "/api/widerruf";
export const PREFILL_ENDPOINT = "/api/widerruf/angaben";
const SIGN_IN_PATH = "/__test-anmelden";
const SESSION_COOKIE = "sitzung=angemeldet";
export const WITHDRAW_PAGES = Object.freeze([
  { form: "/widerruf", undo: "/widerruf/rueckgaengig", langWithoutScripts: "en" },
]);
const FILE_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
});
const HTTP_NOT_FOUND = 404;
const LANG_STORAGE_NAME = "hermes.lang.v2";
const DEADLINE_MS = 10_000;
const POLL_MS = 10;
const HELD_FROM_MS = 1_000;
const AFTER_HASHCHANGE_MS = 50;
const HTTP_OK = 200;
const HTTP_NO_CONTENT = 204;
const HTTP_UNAUTHORIZED = 401;
const TEXT_NODE = 3;

export function json(status, body) {
  return (res) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
}

export function html(status, body) {
  return (res) => {
    res.writeHead(status, { "Content-Type": "text/html" });
    res.end(body);
  };
}

export function hangUp(res) {
  res.destroy();
}

export function neverAnswer() {}

export function heldAnswer() {
  const waiting = [];
  return {
    answer: (res) => waiting.push(res),
    release(answer) {
      for (const res of waiting.splice(0)) answer(res);
    },
  };
}

export function stallInBody(res) {
  res.writeHead(HTTP_OK, { "Content-Type": "application/json" });
  res.write('{"receivedAt":');
}

async function bodyOf(req) {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
}

function letThroughPreflightHappyDomAlwaysSends(req, res, preflightHeaders) {
  const asked = req.headers["access-control-request-headers"] ?? "";
  preflightHeaders.push(...asked.split(",").filter(Boolean));
  res.writeHead(HTTP_NO_CONTENT);
  res.end();
}

function serveBuiltFile(distDir, req, res) {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://gateway").pathname));
  let file = join(distDir, path);
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!file.startsWith(distDir) || !existsSync(file)) {
    res.writeHead(HTTP_NOT_FOUND);
    res.end();
    return;
  }
  res.writeHead(HTTP_OK, {
    "Content-Type": FILE_TYPES[extname(file)] ?? "application/octet-stream",
  });
  res.end(readFileSync(file));
}

function signIn(res) {
  res.writeHead(HTTP_NO_CONTENT, { "Set-Cookie": `${SESSION_COOKIE}; Path=/` });
  res.end();
}

function answerPrefill(gateway, { req, res, path }) {
  const cookies = req.headers.cookie ?? "";
  const signedIn = cookies.split(/;\s*/).includes(SESSION_COOKIE);
  if (signedIn && path === PREFILL_ENDPOINT) gateway.prefill(res);
  else json(HTTP_UNAUTHORIZED, { error: "unauthorized" })(res);
}

function answeredLikeTheServer(gateway, { req, res, path }) {
  if (req.method !== "GET") return false;
  if (path === SIGN_IN_PATH) signIn(res);
  else if (!path.startsWith("/api/") && gateway.distDir) serveBuiltFile(gateway.distDir, req, res);
  else return false;
  return true;
}

async function startGateway() {
  const requests = [];
  const preflightHeaders = [];
  const gateway = {
    requests,
    preflightHeaders,
    answer: neverAnswer,
    prefill: json(HTTP_UNAUTHORIZED, { error: "unauthorized" }),
    distDir: null,
  };
  const server = createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", ORIGIN);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    if (req.method === "OPTIONS") {
      letThroughPreflightHappyDomAlwaysSends(req, res, preflightHeaders);
      return;
    }
    const path = new URL(req.url, "http://gateway").pathname;
    if (answeredLikeTheServer(gateway, { req, res, path })) return;
    const body = await bodyOf(req);
    requests.push({
      method: req.method,
      path: req.url,
      type: req.headers["content-type"] ?? "",
      body,
    });
    if (req.method === "POST") gateway.answer(res);
    else answerPrefill(gateway, { req, res, path });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  gateway.url = `http://127.0.0.1:${server.address().port}`;
  gateway.close = () => {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    return closed;
  };
  return gateway;
}

export async function startSite(prefix, extraEnv = {}) {
  const gateway = await startGateway();
  try {
    const env = { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: gateway.url, ...extraEnv };
    const { workDir, distDir } = buildSite(prefix, "dist", { env });
    gateway.distDir = distDir;
    const close = async () => {
      removeBuild(workDir);
      await gateway.close();
    };
    return { distDir, gateway, close };
  } catch (error) {
    await gateway.close();
    throw error;
  }
}

function holdTimersFromOneSecond(window) {
  const realSet = window.setTimeout.bind(window);
  const realClear = window.clearTimeout.bind(window);
  const held = new Map();
  let now = 0;
  let count = 0;
  const setTimeout = (callback, delay = 0, ...args) => {
    if (delay < HELD_FROM_MS) return realSet(callback, delay, ...args);
    count += 1;
    const id = `held-${count}`;
    held.set(id, { due: now + delay, run: () => callback(...args) });
    return id;
  };
  const clearTimeout = (id) => {
    if (!held.delete(id)) realClear(id);
  };
  Object.assign(window, { setTimeout, clearTimeout });
  return (ms) => {
    now += ms;
    for (const [id, timer] of [...held]) {
      if (timer.due > now) continue;
      held.delete(id);
      timer.run();
    }
  };
}

export function isShown(window, element) {
  for (let node = element; node; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (node.hidden || style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

function shownText(window, node) {
  if (node.nodeType === TEXT_NODE) return node.data;
  if (!node.matches || node.matches("script, style, noscript, template") || !isShown(window, node))
    return "";
  return [...node.childNodes].map((child) => shownText(window, child)).join("");
}

export function textOf(window, element) {
  return shownText(window, element).replaceAll("\u00AD", "").replace(/\s+/g, " ").trim();
}

export async function until(what, ready) {
  const end = Date.now() + DEADLINE_MS;
  while (!ready()) {
    if (Date.now() > end) throw new Error(`Nach ${DEADLINE_MS} ms nicht eingetreten: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

function recordRequests(site, outgoing) {
  const own = [`${ORIGIN}/`, `${site.gateway.url}/`];
  return {
    async beforeAsyncRequest({ request, window }) {
      outgoing.push({ url: request.url, content: JSON.stringify([...request.headers]) });
      return own.some((prefix) => request.url.startsWith(prefix))
        ? undefined
        : new window.Response("");
    },
  };
}

function silenceHashchangeBrowsersDoNotSendForHistoryCalls(window) {
  const { history, location } = window;
  const silenced = [];
  window.addEventListener("hashchange", (event) => {
    const index = silenced.findIndex(
      ({ oldURL, newURL }) => oldURL === event.oldURL && newURL === event.newURL,
    );
    if (index < 0) return;
    silenced.splice(index, 1);
    event.stopImmediatePropagation();
  });
  for (const method of ["pushState", "replaceState"]) {
    const change = history[method].bind(history);
    history[method] = (...args) => {
      const oldURL = location.href;
      const oldHash = location.hash;
      change(...args);
      if (location.hash !== oldHash) silenced.push({ oldURL, newURL: location.href });
    };
  }
}

function createWindow(
  { site, path, outgoing },
  { scripts = true, hash = "", onGatewayAddress = false },
) {
  const pageOrigin = onGatewayAddress ? site.gateway.url : ORIGIN;
  return new Window({
    url: `${pageOrigin}${path}${hash}`,
    settings: {
      enableJavaScriptEvaluation: scripts,
      disableJavaScriptFileLoading: !scripts,
      handleDisabledFileLoadingAsSuccess: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      navigation: {
        disableMainFrameNavigation: true,
        disableChildFrameNavigation: true,
        disableChildPageNavigation: true,
      },
      fetch: {
        virtualServers: [
          { url: `${ORIGIN}/`, directory: site.distDir },
          { url: `${site.gateway.url}/_astro/`, directory: join(site.distDir, "_astro") },
        ],
        interceptor: recordRequests(site, outgoing),
      },
    },
  });
}

async function loadDocument({ site, window, file }, { signedIn = false, waitForRequests = true }) {
  if (signedIn)
    await window.fetch(`${site.gateway.url}${SIGN_IN_PATH}`, { credentials: "include" });
  window.document.write(readFileSync(file, "utf8"));
  if (waitForRequests) await window.happyDOM.waitUntilComplete();
  await until("Stile der Seite geladen", () => window.document.styleSheets.length > 0);
}

export async function openPage(site, path, options = {}) {
  const { lang = "de", browserLanguage = "en-US" } = options;
  const file = join(site.distDir, path, "index.html");
  if (!existsSync(file)) throw new Error(`Die Website hat keine Seite ${path}`);
  const outgoing = [];
  const window = createWindow({ site, path, outgoing }, options);
  window.navigator.sendBeacon = (url, content) => {
    outgoing.push({ url: String(url), content });
    return true;
  };
  Object.defineProperty(window.navigator, "language", { value: browserLanguage });
  if (lang) window.localStorage.setItem(LANG_STORAGE_NAME, lang);
  const advance = holdTimersFromOneSecond(window);
  let reloadAsked = false;
  window.location.reload = () => {
    reloadAsked = true;
  };
  silenceHashchangeBrowsersDoNotSendForHistoryCalls(window);
  await loadDocument({ site, window, file }, options);
  return {
    window,
    document: window.document,
    main: window.document.querySelector("main"),
    advance,
    outgoing,
    wantsReload: () => reloadAsked,
  };
}

export async function untilLaterAnswerArrives(site, { window }) {
  const later = await window.fetch(`${site.gateway.url}/`);
  await later.text();
}

export async function reloadPage(site, page) {
  const { window } = page;
  const { pathname, hash } = window.location;
  const lang = window.localStorage.getItem(LANG_STORAGE_NAME);
  await window.happyDOM.close();
  Object.assign(page, await openPage(site, pathname, { lang, hash }));
}

export async function openOtherLinkInSameTab(site, page, hash) {
  const { window } = page;
  const changed = new Promise((resolve) =>
    window.addEventListener("hashchange", resolve, { once: true }),
  );
  window.location.hash = hash;
  await changed;
  if (page.wantsReload()) await reloadPage(site, page);
}

export async function skipToContent(site, page) {
  const { window, document, main } = page;
  const link = document.querySelector(`a[href="#${main.id}"]`);
  assert.ok(link, "der Link „Zum Inhalt springen“ fehlt");
  link.click();
  await new Promise((resolve) => window.setTimeout(resolve, AFTER_HASHCHANGE_MS));
  if (page.wantsReload()) await reloadPage(site, page);
}

export function visibleForm({ window, main }) {
  const form = main.querySelector("form");
  return form && isShown(window, form) ? form : null;
}

export function fieldsOf(page) {
  const fields = [...page.main.querySelectorAll("input, textarea, select")];
  return fields.filter(
    (field) => !["hidden", "submit"].includes(field.type) && isShown(page.window, field),
  );
}

export function valuesOf(page) {
  return Object.fromEntries(fieldsOf(page).map((field) => [field.name, field.value]));
}

export function sendButton(page) {
  return visibleForm(page)?.querySelector('button:not([type="button"])') ?? null;
}

export function isLocked(button) {
  return button.disabled || button.getAttribute("aria-disabled") === "true";
}

export function fill(page, input) {
  for (const [name, value] of Object.entries(input)) {
    const field = fieldsOf(page).find((candidate) => candidate.name === name);
    if (!field) throw new Error(`Feld ${name} fehlt`);
    field.value = value;
    field.dispatchEvent(new page.window.Event("input", { bubbles: true }));
  }
}

export function sentTo({ gateway }, endpoint = ENDPOINT) {
  return gateway.requests.filter(({ path }) => path === endpoint);
}

export function assertResultFocused({ window, document, main }) {
  const focused = document.activeElement;
  assert.ok(
    main !== focused && main.contains(focused) && isShown(window, focused),
    "der Fokus steht nicht auf dem Ergebnis",
  );
  assert.ok(
    !focused.matches("input, textarea, button"),
    "der Fokus steht noch im Formular statt auf dem Ergebnis",
  );
  assert.notEqual(
    textOf(window, focused),
    "",
    "das Element mit dem Fokus hat keinen Text zum Vorlesen",
  );
}

export function isReadAloud({ window, main }, pattern) {
  const live = [
    ...main.querySelectorAll(
      '[role="status"], [role="alert"], [aria-live="polite"], [aria-live="assertive"]',
    ),
  ];
  return live.some((region) => pattern.test(textOf(window, region)));
}

export function languageButtons({ window, document }) {
  return [...document.querySelectorAll("footer button")].filter(
    (button) => isShown(window, button) && /^(DE|EN)$/.test(button.textContent.trim()),
  );
}

function forgetStylesHappyDomCachedForOldLanguage(document) {
  for (const element of document.querySelectorAll("body *")) {
    element.setAttribute("data-touched", "");
    element.removeAttribute("data-touched");
  }
}

export function chooseLanguage(page, lang) {
  const button = languageButtons(page).find(
    (candidate) => candidate.textContent.trim() === lang.toUpperCase(),
  );
  assert.ok(button, `Im Fuß fehlt der Knopf ${lang.toUpperCase()}`);
  button.click();
  forgetStylesHappyDomCachedForOldLanguage(page.document);
}

export function chooseLanguageInOtherTab({ window }, lang) {
  window.localStorage.setItem(LANG_STORAGE_NAME, lang);
}
