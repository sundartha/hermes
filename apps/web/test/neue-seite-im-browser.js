import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { text as readText } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { findChrome } from "../../../test/gemeinsam/widget-im-rahmen.js";
import { launch } from "../../../test/gemeinsam/widget-ladezeit-messen.mjs";
import { warteAufErgebnis } from "../../../test/gemeinsam/instanz-ausgabe.js";
import { securityHeaders } from "../../../src/utils/middleware.ts";
import { browserClock, isDataRequest, openRequests } from "./uhr-im-browser.js";

const RENDER_YAML = fileURLToPath(new URL("../../../render.yaml", import.meta.url));
const DEADLINE_MS = 15_000;
const COMMAND_DEADLINE_MS = 60_000;
const COMMAND_SHOWN_CHARS = 300;
const POLL_MS = 25;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
export const UNKNOWN_ADDRESS = "/gibt-es-nicht";
export const statusExpectedAt = (path) => (path === UNKNOWN_ADDRESS ? HTTP_NOT_FOUND : HTTP_OK);
const KEYS = Object.freeze({
  Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  BackTab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 },
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  BackSpace: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " ", modifiers: 8 },
  End: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
});
const SPOKEN_STATES = Object.freeze(["pressed", "disabled"]);
const GESTURE_START = Object.freeze({ "x": 160, "y": 300 });
const SWIPE_FROM_EDGE_PX = 10;
const SWIPE_STEP_PX = 50;
const FINGER_RESTS_MS = 200;
const FINGERS = 5;
export const TOUCH_DEVICE_EVEN_WHILE_LEAVING = Object.freeze(["--blink-settings=primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1"]);
export const FAST_ANIMATIONS = Object.freeze({ animationSpeed: 8 });
export const NO_ANSWER = Symbol("keine Antwort");
const VIOLATIONS = "__cspVerstoesse";
const MOTIONS = "__bewegungen";
const NOTICEABLE_MS = 50;
const PAGE_CHANGED = "Inspected target navigated or closed";
const HALF = 2;

const RECORD_COPIED = `window.__kopiert = [];
const copiedBySelection = () => {
  const field = document.activeElement;
  if (field && typeof field.selectionStart === "number") return field.value.slice(field.selectionStart, field.selectionEnd);
  return String(getSelection());
};`;
const setClipboard = (value) => `Object.defineProperty(Navigator.prototype, "clipboard", { configurable: true, get: () => (${value}) });`;
export const CLIPBOARD_ALLOWED = `${RECORD_COPIED}
${setClipboard("{ writeText: async (text) => { window.__kopiert.push(text); } }")}`;
export const CLIPBOARD_MISSING = `${RECORD_COPIED}
${setClipboard("undefined")}
document.execCommand = () => { window.__kopiert.push(copiedBySelection()); return true; };`;
export const CLIPBOARD_REFUSED = `${RECORD_COPIED}
${setClipboard('{ writeText: async () => { throw new DOMException("denied", "NotAllowedError"); } }')}
document.execCommand = () => false;`;

const CONTENT_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".xml": "application/xml",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
});

export { findChrome };

export function websiteCsp() {
  const blueprint = readFileSync(RENDER_YAML, "utf8");
  const hit = /name:\s*Content-Security-Policy\s*\n\s*value:\s*(.+)/.exec(blueprint);
  if (!hit) throw new Error("render.yaml setzt keine Content-Security-Policy");
  return hit[1].trim().replace(/^["']|["']$/g, "");
}

export function isShown(element) {
  if (!element?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0;
}

export function whenScrollingRests() {
  const REST_MS = 400;
  const nextFrame = window.__testuhr?.requestRealFrame ?? requestAnimationFrame;
  return new Promise((done) => {
    let last = null;
    const look = (now) => {
      if (scrollY !== last?.place || document.documentElement.hasAttribute("data-faehrt")) last = { place: scrollY, since: now };
      if (now - last.since >= REST_MS) done(scrollY);
      else nextFrame(look);
    };
    nextFrame(look);
  });
}

export function shownText(element) {
  const withoutSoftHyphens = (element.innerText ?? element.textContent).replaceAll("\u00AD", "");
  return withoutSoftHyphens.replace(/\s+/g, " ").trim();
}

export function clickByText(scope, label) {
  return `(() => {
    const wanted = ${JSON.stringify(label.toLowerCase())};
    const target = [...document.querySelectorAll(${JSON.stringify(scope)})].find((candidate) => candidate.checkVisibility() && candidate.innerText.trim().toLowerCase() === wanted);
    target?.click();
    return Boolean(target);
  })()`;
}

export function headingInWindow(wording) {
  const heading = [...document.querySelectorAll("h2")].find((candidate) => isShown(candidate) && shownText(candidate) === wording);
  if (!heading) return false;
  const box = heading.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / HALF, box.top + box.height / HALF);
  return box.top >= 0 && box.bottom <= innerHeight && heading.contains(hit);
}

export function gatewayCsp() {
  let headers = {};
  securityHeaders({ path: "/" }, { set: (values) => { headers = values; } }, () => {});
  const csp = headers["Content-Security-Policy"];
  if (!csp) throw new Error("Das Gateway setzt keine Content-Security-Policy");
  return csp;
}

function fileFor(distDir, pathname) {
  const clean = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, "");
  const direct = join(distDir, clean);
  if (existsSync(direct) && statSync(direct).isFile()) return direct;
  const index = join(direct, "index.html");
  return existsSync(index) ? index : null;
}

const accountPageFor = (distDir, path) => (path.startsWith("/app/") ? fileFor(distDir, "/app") : null);

export async function serveSite(distDir, { csp = websiteCsp(), respond = () => null } = {}) {
  const server = createServer(async (request, response) => {
    const { pathname: path, searchParams: query } = new URL(request.url, "http://x");
    const headers = { "Content-Security-Policy": csp, "Cache-Control": "no-store" };
    const body = request.method === "POST" ? await readText(request) : "";
    const reply = await respond({ method: request.method, path, query, body });
    if (reply?.abort) {
      request.socket.destroy();
      return;
    }
    if (reply) {
      response.writeHead(reply.status, { ...headers, "Content-Type": reply.type });
      for await (const part of reply.parts ?? []) response.write(part);
      response.end(reply.body);
      return;
    }
    const file = fileFor(distDir, path) ?? accountPageFor(distDir, path);
    if (!file) {
      response.writeHead(HTTP_NOT_FOUND, { ...headers, "Content-Type": CONTENT_TYPES[".html"] });
      response.end(readFileSync(join(distDir, "404.html")));
      return;
    }
    response.writeHead(HTTP_OK, { ...headers, "Content-Type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream" });
    response.end(readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const close = () => {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    return closed;
  };
  return { origin, close };
}

function connect(url) {
  const socket = new WebSocket(url);
  const pending = new Map();
  const listeners = new Set();
  let counter = 0;
  const settleCommand = (id) => {
    const waiting = pending.get(id);
    clearTimeout(waiting?.deadline);
    pending.delete(id);
    return waiting;
  };
  const giveUp = (id, reason) => {
    const { reject, method, params } = settleCommand(id);
    reject(new Error(`${reason}: ${method} ${JSON.stringify(params).slice(0, COMMAND_SHOWN_CHARS)}`));
  };
  const reportLostBrowser = () => [...pending.keys()].forEach((id) => giveUp(id, "Der Browser ist weg, bevor er geantwortet hat"));
  socket.addEventListener("close", reportLostBrowser);
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.method) {
      for (const listener of listeners) listener(message);
      return;
    }
    const waiting = settleCommand(message.id);
    if (!waiting) return;
    if (message.error) waiting.reject(new Error(`${waiting.method}: ${message.error.message}`));
    else waiting.resolve(message.result);
  });
  const opened = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", reject);
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      counter += 1;
      const id = counter;
      const deadline = setTimeout(() => giveUp(id, `Der Browser hat nach ${COMMAND_DEADLINE_MS} ms nicht geantwortet`), COMMAND_DEADLINE_MS);
      pending.set(id, { resolve, reject, method, params, deadline });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  const close = () => {
    socket.removeEventListener("close", reportLostBrowser);
    pending.forEach(({ deadline }) => clearTimeout(deadline));
    socket.close();
  };
  return { opened, send, on: (listener) => listeners.add(listener), close };
}

const RECORD_VIOLATIONS = `
window.${VIOLATIONS} = [];
document.addEventListener("securitypolicyviolation", (event) => {
  window.${VIOLATIONS}.push(event.violatedDirective + " " + (event.blockedURI || "inline") + " " + (event.sourceFile || "") + ":" + event.lineNumber);
});
`;

function fulfilment({ status = HTTP_OK, headers = {}, body = "" }) {
  return {
    responseCode: status,
    responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
    body: Buffer.from(body).toString("base64"),
  };
}

function reactionTo(request, { answered, origin }) {
  if (answered === NO_ANSWER) return ["Fetch.failRequest", { errorReason: "ConnectionFailed" }];
  if (answered) return ["Fetch.fulfillRequest", fulfilment(answered)];
  if (new URL(request.url).origin === origin) return ["Fetch.continueRequest", {}];
  return ["Fetch.failRequest", { errorReason: "BlockedByClient" }];
}

const RECORD_MOTIONS = `
window.${MOTIONS} = [];
document.addEventListener("animationstart", (event) => {
  const noticeable = event.target.getAnimations({ subtree: true }).some((animation) => animation.effect.getComputedTiming().activeDuration > ${NOTICEABLE_MS});
  if (noticeable) window.${MOTIONS}.push(event.animationName);
}, true);
`;

function underMouse() {
  const element = [...document.querySelectorAll(":hover")].at(-1);
  return element ? element.cloneNode().outerHTML : "keinem Element der Seite";
}

async function repeat(attempt, giveUp) {
  for (;;) {
    const reached = await attempt();
    if (reached) return reached;
    giveUp();
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

function waitFor(what, attempt, { clockStopped }) {
  if (clockStopped) return warteAufErgebnis(what, (abort) => repeat(attempt, () => abort.throwIfAborted()));
  const end = Date.now() + DEADLINE_MS;
  return repeat(attempt, () => {
    if (Date.now() > end) throw new Error(`Nach ${DEADLINE_MS} ms nicht eingetreten: ${what()}`);
  });
}

function pageTools(send, sessionId, isClockStopped) {
  const reach = (what, attempt) => waitFor(what, attempt, { clockStopped: isClockStopped() });

  async function evaluate(expression) {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
      throw new Error(`Im Browser fehlgeschlagen: ${detail}`);
    }
    return result.result.value;
  }

  async function until(what, expression) {
    await reach(() => what, () => evaluate(expression).catch(() => false));
  }

  async function onFinalPage(read) {
    const { value } = await reach(() => "Seite geladen, ohne dass sie dabei wechselt", async () => {
      await until("Seite geladen", `document.readyState === "complete"`);
      try {
        return { value: await evaluate(read) };
      } catch (error) {
        if (!error.message.includes(PAGE_CHANGED)) throw error;
        return null;
      }
    });
    return value;
  }

  async function settle() {
    await onFinalPage(`(async () => {
      const nextFrame = () => new Promise((done) => (window.__testuhr?.requestRealFrame ?? requestAnimationFrame)(done));
      const isMoving = ({ timeline, playState, effect }) => timeline === document.timeline && playState === "running" && effect?.getTiming().iterations !== Infinity;
      await document.fonts.ready;
      while (document.getAnimations().some(isMoving)) await nextFrame();
      await nextFrame();
      await nextFrame();
    })()`);
  }

  async function holdKey(name) {
    const key = (event) => send("Input.dispatchKeyEvent", { ...KEYS[name], ...event }, sessionId);
    await key({ type: "keyDown" });
    return {
      repeat: () => key({ type: "keyDown", autoRepeat: true }),
      release: async () => {
        await key({ type: "keyUp" });
        await settle();
      },
    };
  }

  async function press(name) {
    const key = await holdKey(name);
    await key.release();
  }

  const mouse = (type, { left, top }, button) => send("Input.dispatchMouseEvent", { type, "x": left, "y": top, ...button }, sessionId);

  async function moveMouse(spot) {
    await mouse("mouseMoved", spot);
    await settle();
  }

  async function pressMouse(spot) {
    const mainButton = { button: "left", clickCount: 1 };
    await mouse("mousePressed", spot, mainButton);
    await settle();
    await mouse("mouseReleased", spot, mainButton);
    await settle();
  }

  async function clickAt(left, top) {
    await moveMouse({ left, top });
    await pressMouse({ left, top });
  }

  async function clickOn(what, element) {
    let mouseIsOn = "noch keinem Element";
    const { spot } = await reach(() => `Die Maus ist auf: ${what}. Sie ist auf: ${mouseIsOn}`, async () => {
      await evaluate(`(${element}).scrollIntoView({ block: "center", behavior: "instant" })`);
      await settle();
      const { left, top, width, height } = await evaluate(`(${element}).getBoundingClientRect().toJSON()`);
      const middle = { left: left + width / HALF, top: top + height / HALF };
      await moveMouse(middle);
      if (await evaluate(`(${element}).matches(":hover")`)) return { spot: middle };
      mouseIsOn = await evaluate(`(${underMouse})()`);
      return null;
    });
    await pressMouse(spot);
  }

  return { reach, evaluate, onFinalPage, until, settle, holdKey, press, clickAt, clickOn };
}

async function playAnimationsAt(playbackRate, send, sessionId) {
  await send("Animation.enable", {}, sessionId);
  await send("Animation.setPlaybackRate", { playbackRate }, sessionId);
}

async function imitateVisitor(send, sessionId, { userAgent, browserLanguage, reducedMotion, contrastTheme, touch = false, animationSpeed }) {
  const language = browserLanguage.split("-")[0];
  await send("Emulation.setUserAgentOverride", { userAgent, acceptLanguage: `${browserLanguage},${language}` }, sessionId);
  await send("Emulation.setLocaleOverride", { locale: browserLanguage }, sessionId);
  await send("Emulation.setScrollbarsHidden", { hidden: true }, sessionId);
  await send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
  if (touch) await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: FINGERS }, sessionId);
  const motion = { name: "prefers-reduced-motion", value: reducedMotion ? "reduce" : "no-preference" };
  const contrast = contrastTheme ? [{ name: "forced-colors", value: "active" }, { name: "prefers-color-scheme", value: contrastTheme }] : [];
  await send("Emulation.setEmulatedMedia", { features: [motion, ...contrast] }, sessionId);
  if (animationSpeed) await playAnimationsAt(animationSpeed, send, sessionId);
}

function inputTools(send, sessionId) {
  async function readAloud(expression) {
    const { result } = await send("Runtime.evaluate", { expression }, sessionId);
    if (!result.objectId) throw new Error(`Kein Element für den Vorlesebaum: ${expression}`);
    const { nodes } = await send("Accessibility.queryAXTree", { objectId: result.objectId }, sessionId);
    const statesOf = (node) => Object.fromEntries((node.properties ?? []).filter(({ name }) => SPOKEN_STATES.includes(name)).map(({ name, value }) => [name, value.value]));
    return nodes.filter((node) => !node.ignored).map((node) => ({ role: node.role?.value ?? "", name: node.name?.value ?? "", ...statesOf(node) }));
  }

  async function turnWheel(distance) {
    await send("Input.dispatchMouseEvent", { ...GESTURE_START, type: "mouseWheel", deltaX: 0, deltaY: -distance }, sessionId);
    await send("Runtime.evaluate", { expression: `(${whenScrollingRests})()`, awaitPromise: true }, sessionId);
  }

  async function swipe(distance, { beforeLettingGo = async () => {} } = {}) {
    const touch = (type, touchPoints) => send("Input.dispatchTouchEvent", { type, touchPoints }, sessionId);
    const { result: height } = await send("Runtime.evaluate", { expression: "innerHeight" }, sessionId);
    const start = { ...GESTURE_START, "y": distance < 0 ? height.value - SWIPE_FROM_EDGE_PX : SWIPE_FROM_EDGE_PX };
    const steps = Math.ceil(Math.abs(distance) / SWIPE_STEP_PX);
    await touch("touchStart", [start]);
    for (let step = 1; step <= steps; step += 1) {
      await touch("touchMove", [{ ...start, "y": start.y + (distance * step) / steps }]);
    }
    await new Promise((resolve) => setTimeout(resolve, FINGER_RESTS_MS));
    await beforeLettingGo();
    await touch("touchEnd", []);
  }

  async function type(text) {
    await send("Input.insertText", { text }, sessionId);
  }

  async function drag(from, to) {
    const mouse = (type, spot, button) => send("Input.dispatchMouseEvent", { type, "x": spot.left, "y": spot.top, ...button }, sessionId);
    const mainButton = { button: "left", clickCount: 1 };
    await mouse("mouseMoved", from);
    await mouse("mousePressed", from, mainButton);
    await mouse("mouseMoved", to, { button: "left", buttons: 1 });
    await mouse("mouseReleased", to, mainButton);
  }

  return {
    readAloud,
    type,
    drag,
    swipe,
    turnWheel,
  };
}

function holdableRequests(resume) {
  const holds = new Set();
  return {
    pass(paused, url) {
      const hold = [...holds].find(({ pattern }) => pattern.test(new URL(url).pathname));
      if (hold) hold.waiting.push(paused);
      else resume(paused);
      return Boolean(hold);
    },
    hold(pattern) {
      const hold = { pattern, waiting: [] };
      holds.add(hold);
      return {
        count: () => hold.waiting.length,
        release() {
          holds.delete(hold);
          hold.waiting.splice(0).forEach(resume);
        },
      };
    },
  };
}

export async function assertClean(tab, { erlaubt = [] } = {}) {
  assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy aus render.yaml");
  const foreign = tab.foreign.filter((url) => !erlaubt.includes(url));
  assert.deepEqual(foreign, [], "Die Seite fragt einen fremden Ursprung an");
  const { breite, fenster } = await tab.evaluate(`({ breite: document.documentElement.scrollWidth, fenster: innerWidth })`);
  assert.ok(breite <= fenster, `waagrechter Überlauf: ${breite} px bei ${fenster} px Breite`);
}

export function assertClearOfCutout({ texts, viewportWidth }, { path, cutout }) {
  const tolerancePx = 1;
  const covered = texts
    .filter(({ left, right }) => left < cutout - tolerancePx || right > viewportWidth - cutout + tolerancePx)
    .map(({ text, left, right }) => `„${text}“ von ${Math.round(left)} bis ${Math.round(right)} px`);
  assert.ok(texts.length > 0, `${path}: kein sichtbarer Text`);
  assert.deepEqual(covered, [], `${path}: Text liegt unter der ${cutout} px breiten Kamera-Aussparung: ${covered.join(" | ")}`);
}

function observePage({ origin, send, sessionId, answer, open }) {
  const foreign = [];
  const requests = [];
  const scriptErrors = [];
  const reply = (requestId, [method, params]) => send(method, { requestId, ...params }, sessionId).catch(() => {});
  const own = holdableRequests(({ requestId, networkId }) => {
    open.letGo(networkId);
    reply(requestId, ["Fetch.continueRequest", {}]);
  });
  let loads = 0;
  function react(params) {
    const { requestId, networkId, request, resourceType } = params;
    requests.push(request.url);
    const answered = answer(request);
    const sameOrigin = new URL(request.url).origin === origin;
    if (!answered && sameOrigin) {
      if (own.pass({ requestId, networkId }, request.url)) open.hold(networkId);
      return;
    }
    if (!answered) foreign.push(request.url);
    if (answered instanceof Promise && isDataRequest(resourceType)) open.hold(networkId);
    Promise.resolve(answered).then((arrived) => {
      open.letGo(networkId);
      reply(requestId, reactionTo(request, { answered: arrived, origin }));
    });
  }
  function handle({ method, params }) {
    open.handle({ method, params });
    if (method === "Page.loadEventFired") loads += 1;
    if (method === "Runtime.exceptionThrown") {
      const { text, exception } = params.exceptionDetails;
      scriptErrors.push(exception?.description ?? text);
    }
    if (method === "Fetch.requestPaused") react(params);
  }
  return { foreign, requests, scriptErrors, hold: own.hold, loads: () => loads, handle };
}

export async function startBrowser(chrome, origin, browserArgs = []) {
  const browser = launch(chrome, browserArgs);
  const client = connect(await browser.endpoint);
  await client.opened;
  const { send } = client;
  const { userAgent: ownUserAgent } = await send("Browser.getVersion");
  const pages = new Map();
  client.on((message) => {
    const page = pages.get(message.sessionId);
    if (page) page.handle(message);
  });

  async function openTab({ width, height, browserLanguage = "en-US", reducedMotion = false, contrastTheme = null, answer = () => null, cutout = 0, beforeScripts = [], userAgent = ownUserAgent, touch, animationSpeed }) {
    const { browserContextId } = await send("Target.createBrowserContext", { disposeOnDetach: true });
    const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const open = openRequests();
    const page = observePage({ origin, send, sessionId, answer, open });
    pages.set(sessionId, page);
    await send("Page.enable", {}, sessionId);
    await send("Runtime.enable", {}, sessionId);
    await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] }, sessionId);
    await send("Page.addScriptToEvaluateOnNewDocument", { source: RECORD_VIOLATIONS + RECORD_MOTIONS }, sessionId);
    const { reach, evaluate, onFinalPage, until, settle, holdKey, press, clickAt, clickOn } = pageTools(send, sessionId, () => clock.isStopped());
    const clock = browserClock({ send: (method, params) => send(method, params, sessionId), loads: page.loads, onFinalPage, requests: open });
    for (const source of beforeScripts) await clock.addPageScript(source);
    await imitateVisitor(send, sessionId, { userAgent, browserLanguage, reducedMotion, contrastTheme, touch, animationSpeed });
    const setSize = (size) =>
      send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: false }, sessionId);
    await setSize({ width, height });
    if (cutout) await send("Emulation.setSafeAreaInsetsOverride", { insets: { left: cutout, right: cutout } }, sessionId);

    async function waitForLoad(before, { scripts = true } = {}) {
      await reach(() => "Seite geladen", () => page.loads() > before);
      if (scripts) await settle();
    }

    return {
      foreign: page.foreign,
      requests: page.requests,
      scriptErrors: page.scriptErrors,
      hold: page.hold,
      cdp: (method, params = {}) => send(method, params, sessionId),
      loads: page.loads,
      uhr: clock.uhr,
      ruhe: clock.ruhe,
      evaluate,
      until,
      settle,
      ...inputTools(send, sessionId),
      async open(path, { scripts = true } = {}) {
        const before = page.loads();
        if (!scripts) await send("Emulation.setScriptExecutionDisabled", { value: true }, sessionId);
        await send("Page.navigate", { url: `${origin}${path}` }, sessionId);
        await waitForLoad(before, { scripts });
        if (!scripts) await send("Emulation.setScriptExecutionDisabled", { value: false }, sessionId).then(settle);
        return onFinalPage(`performance.getEntriesByType("navigation")[0].responseStatus`);
      },
      async reload() {
        const before = page.loads();
        await send("Page.reload", {}, sessionId);
        await waitForLoad(before);
      },
      async back(path) {
        const { currentIndex, entries } = await send("Page.getNavigationHistory", {}, sessionId);
        assert.ok(currentIndex > 0, `Vor dieser Seite war keine andere, „Zurück“ auf ${path} geht nicht`);
        await send("Page.navigateToHistoryEntry", { entryId: entries[currentIndex - 1].id }, sessionId);
        await until(`Zurück auf ${path}`, `location.pathname + location.hash === ${JSON.stringify(path)}`);
        await settle();
      },
      async resize(size) {
        await setSize(size);
        await settle();
      },
      holdKey,
      press,
      clickAt,
      clickOn,
      async visited() {
        const { currentIndex, entries } = await send("Page.getNavigationHistory", {}, sessionId);
        return entries.slice(0, currentIndex + 1).map((entry) => entry.url);
      },
      violations: () => evaluate(`window.${VIOLATIONS}`),
      motions: () => evaluate(`window.${MOTIONS}`),
      close: async () => {
        pages.delete(sessionId);
        await send("Target.closeTarget", { targetId }).catch(() => {});
        await send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
      },
    };
  }

  return {
    openTab,
    stop: async () => {
      await browser.stop(send);
      client.close();
    },
  };
}
