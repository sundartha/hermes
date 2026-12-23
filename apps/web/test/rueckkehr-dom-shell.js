import { readFileSync } from "node:fs";
import { join } from "node:path";
import { argv, stdout } from "node:process";
import { pathToFileURL } from "node:url";
import { VirtualConsoleLogLevelEnum, Window } from "happy-dom";

export const LANG = "de";
export const SHELL_HTML = join("app", "index.html");
export const OK_TONE = "ok";
export const ERR_TONE = "err";
export const NEUTRAL_TONE = "neutral";

const ORIGIN = "https://app.hermes.test";
const STATE_PATH = "/api/self-service/state";
const ASSET_PREFIX = "/_astro/";
const LANG_KEY = "hermes.lang.v2";
const DEADLINE_MS = 10_000;
const POLL_MS = 10;
const FIRST_ARGUMENT = 2;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_BLOCKED = 599;
const OK_CLASS = "billing-msg--ok";
const ERR_CLASS = "billing-msg--err";
const DEFAULT_OPTIONS = Object.freeze({ lang: LANG, width: 1024, extraState: {} });
const WORDING_ATTRIBUTES = ["aria-label", "placeholder", "title", "alt"];
const CARD_CONTROLS = ".card button, .card a, .card input";
const FOCUS_END = /:focus(-visible)?$/;
const TEXT_NODE = 3;
const HIDDEN_VISIBILITY = new Set(["hidden", "collapse"]);

const TENANT_STATE = Object.freeze({
  hasCard: true,
  agent: { owner: "Probe", number: "+4930123456", numberStatus: "active" },
  subscription: {},
  calls: [],
});

function jsonResponse(window, status, body) {
  return new window.Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function interceptor(requests, scriptsRan, extraState) {
  return {
    async beforeAsyncRequest({ request, window }) {
      const url = new URL(request.url);
      requests.push(url.href);
      if (url.origin !== ORIGIN) return jsonResponse(window, HTTP_BLOCKED, { error: "extern" });
      if (url.pathname === STATE_PATH) {
        await scriptsRan;
        return jsonResponse(window, HTTP_OK, { ...TENANT_STATE, ...extraState });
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

function isShown(window, element) {
  if (!isDrawn(element) || HIDDEN_VISIBILITY.has(window.getComputedStyle(element).visibility)) return false;
  for (let node = element; node; node = node.parentElement) {
    if (window.getComputedStyle(node).display === "none") return false;
  }
  return true;
}

function toneOf(element) {
  const ok = element.classList.contains(OK_CLASS);
  const err = element.classList.contains(ERR_CLASS);
  if (ok && err) return "beide";
  if (ok) return OK_TONE;
  if (err) return ERR_TONE;
  return NEUTRAL_TONE;
}

function glyphOf(document, element) {
  let glyph = "";
  for (const sheet of document.styleSheets) {
    for (const rule of sheet.cssRules) {
      const content = rule.style?.content;
      if (!content || !String(rule.selectorText).includes(":before")) continue;
      const bases = rule.selectorText.split(",").map((selector) => selector.replace(/::?before$/, ""));
      if (bases.some((selector) => element.matches(selector))) glyph = content;
    }
  }
  return glyph;
}

function lookOf(window, element) {
  const own = window.getComputedStyle(element);
  const glyph = glyphOf(window.document, element);
  const backdrop = [];
  for (let node = element.parentElement; node; node = node.parentElement) {
    backdrop.unshift(window.getComputedStyle(node).backgroundColor);
  }
  return {
    color: own.color,
    background: own.backgroundColor,
    fontWeight: own.fontWeight,
    borderColor: own.borderLeftColor,
    borderWidth: own.borderLeftWidth,
    borderStyle: own.borderLeftStyle,
    glyph,
    backdrop,
  };
}

function drawsMark({ style }) {
  return [style?.outline, style?.boxShadow].some((mark) => mark && mark !== "none");
}

function focusMarkSelectors(document) {
  const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]);
  const marking = rules.filter(drawsMark);
  const selectors = marking.flatMap((rule) => rule.selectorText.split(",")).map((selector) => selector.trim());
  const onFocus = selectors.filter((selector) => FOCUS_END.test(selector));
  return onFocus.map((selector) => selector.replace(FOCUS_END, ""));
}

function nameOf(element) {
  return element.id || element.className || element.tagName.toLowerCase();
}

function controlsOf(window) {
  const focusSelectors = focusMarkSelectors(window.document);
  return [...window.document.querySelectorAll(CARD_CONTROLS)].map((element) => ({
    name: nameOf(element),
    minHeight: window.getComputedStyle(element).minHeight,
    focusMarked: focusSelectors.some((selector) => element.matches(selector)),
  }));
}

function cardTextsOf(window) {
  const hasOwnText = (element) => [...element.childNodes].some((node) => node.nodeType === TEXT_NODE && node.data.trim());
  const elements = [...window.document.querySelectorAll(".card *")];
  const withText = elements.filter((element) => element.matches("input") || hasOwnText(element));
  return withText.map((element) => ({ name: nameOf(element), look: lookOf(window, element) }));
}

async function settle(window, ready) {
  const end = Date.now() + DEADLINE_MS;
  for (;;) {
    await window.happyDOM.waitUntilComplete();
    if (ready()) break;
    if (Date.now() > end) throw new Error(`Shell nicht binnen ${DEADLINE_MS} ms gezeichnet`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  await window.happyDOM.waitUntilComplete();
}

function oneLine(text) {
  return text.replace(/\s+/g, " ").trim();
}

function menuOf(window) {
  return [...window.document.querySelectorAll(".dash-nav a")].map((link) => {
    const section = window.document.querySelector(link.getAttribute("href"));
    return {
      text: oneLine([...link.children].map((part) => part.textContent).join(" ")),
      href: link.getAttribute("href"),
      sectionShown: section !== null && isShown(window, section),
    };
  });
}

function wordingOf(document) {
  const body = document.body.cloneNode(true);
  for (const code of body.querySelectorAll("script, style")) code.remove();
  const elements = [...body.querySelectorAll("*")];
  const labels = elements.flatMap((element) => WORDING_ATTRIBUTES.map((name) => element.getAttribute(name) ?? ""));
  return oneLine([body.textContent, ...labels].join(" "));
}

async function openShell(dir, target, options) {
  const { lang, width, extraState } = { ...DEFAULT_OPTIONS, ...options };
  const requests = [];
  let releaseState;
  const scriptsRan = new Promise((resolve) => {
    releaseState = resolve;
  });
  const window = new Window({
    url: `${ORIGIN}${target}`,
    width,
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      navigation: {
        disableMainFrameNavigation: true,
        disableChildFrameNavigation: true,
        disableChildPageNavigation: true,
      },
      fetch: {
        interceptor: interceptor(requests, scriptsRan, extraState),
        virtualServers: [{ url: `${ORIGIN}/`, directory: dir }],
      },
    },
  });
  const errors = [];
  window.addEventListener("error", (event) => errors.push(String(event.error ?? event.message)));
  const collectConsoleErrors = () => {
    for (const entry of window.happyDOM.virtualConsolePrinter.read()) {
      if (entry.level >= VirtualConsoleLogLevelEnum.error) errors.push(entry.message.map(String).join(" "));
    }
    return errors.length > 0;
  };
  window.localStorage.setItem(LANG_KEY, lang);
  try {
    window.document.write(readFileSync(join(dir, SHELL_HTML), "utf8"));
    const document = window.document;
    const modules = [...document.querySelectorAll('script[type="module"][src]')];
    if (modules.length === 0) throw new Error("Shell-Seite lädt keine Modul-Skripte");
    afterAll(modules).then(releaseState);
    const card = () => document.getElementById("billing-card");
    await settle(window, () => collectConsoleErrors() || (card() !== null && isDrawn(card())));
    collectConsoleErrors();
    const msg = document.getElementById("billing-msg");
    return {
      text: msg ? msg.textContent : null,
      shown: msg ? isShown(window, msg) && msg.textContent !== "" : false,
      tone: msg ? toneOf(msg) : null,
      look: msg ? lookOf(window, msg) : null,
      cardShown: card() ? isShown(window, card()) : false,
      cardStatus: document.getElementById("billing-card-status")?.textContent ?? null,
      search: window.location.search,
      menu: menuOf(window),
      menuColumns: window.getComputedStyle(document.querySelector(".dash-nav")).gridTemplateColumns,
      wording: wordingOf(document),
      controls: controlsOf(window),
      cardTexts: cardTextsOf(window),
      errors,
      external: requests.filter((href) => new URL(href).origin !== ORIGIN),
    };
  } finally {
    await window.happyDOM.close();
  }
}

if (import.meta.url === pathToFileURL(argv[1]).href) {
  const [dir, target, options = "{}"] = argv.slice(FIRST_ARGUMENT);
  stdout.write(JSON.stringify(await openShell(dir, target, JSON.parse(options))));
}
