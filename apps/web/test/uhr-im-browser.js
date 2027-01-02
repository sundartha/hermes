import assert from "node:assert/strict";
import { warteAufErgebnis } from "../../../test/gemeinsam/instanz-ausgabe.js";

const DATA_REQUESTS = Object.freeze(["XHR", "Fetch"]);
const SMOOTH_FRAME_MS = 16;

function installClock(start, frameMs) {
  if (window !== window.top) return;
  const FIRST_OWN_ID = 1_000_000_000;
  const RealDate = Date;
  const real = { setTimeout: window.setTimeout.bind(window), clearTimeout: window.clearTimeout.bind(window), requestAnimationFrame: window.requestAnimationFrame.bind(window), fetch: window.fetch.bind(window) };
  const performanceAtStart = performance.now();
  const waiting = new Map();
  let now = start;
  let lastId = FIRST_OWN_ID;

  const sinceLoad = () => performanceAtStart + now - start;

  function wait(entry) {
    lastId += 1;
    waiting.set(lastId, entry);
    return lastId;
  }

  function forget(id) {
    if (!waiting.delete(id)) real.clearTimeout(id);
  }

  const readToTheEnd = (response) => response.arrayBuffer().catch(() => {});

  const wholeMs = (ms) => Math.trunc(Number(ms)) || 0;

  window.Date = new Proxy(RealDate, {
    construct: (target, given, newTarget) => Reflect.construct(target, given.length > 0 ? given : [now], newTarget),
    apply: () => new RealDate(now).toString(),
  });
  RealDate.prototype.constructor = window.Date;
  RealDate.now = () => now;
  performance.now = sinceLoad;

  window.setTimeout = (callback, ms, ...given) => {
    const delay = wholeMs(ms);
    if (delay <= 0) return real.setTimeout(callback, 0, ...given);
    return wait({ due: now + delay, run: () => callback(...given) });
  };
  window.setInterval = (callback, ms, ...given) => {
    const every = Math.max(1, wholeMs(ms));
    return wait({ due: now + every, every, run: () => callback(...given) });
  };
  window.requestAnimationFrame = (callback) => wait({ due: now - (now % frameMs) + frameMs, run: () => callback(sinceLoad()) });
  window.clearTimeout = forget;
  window.clearInterval = forget;
  window.cancelAnimationFrame = (id) => { waiting.delete(id); };

  window.fetch = async (...given) => {
    const response = await real.fetch(...given);
    readToTheEnd(response.clone());
    return response;
  };

  function nextUntil(target) {
    const [first] = [...waiting].filter(([, { due }]) => due <= target).sort(([, one], [, other]) => one.due - other.due);
    return first;
  }

  function fire([id, entry]) {
    now = Math.max(now, entry.due);
    waiting.delete(id);
    if (entry.every) waiting.set(id, { ...entry, due: entry.due + entry.every });
    try {
      entry.run();
    } catch (error) {
      reportError(error);
    }
  }

  function realRound() {
    return new Promise((done) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        port1.close();
        real.setTimeout(done, 0);
      };
      port2.postMessage(null);
    });
  }

  const realFrame = () => new Promise((done) => real.requestAnimationFrame(done));

  window.__testuhr = {
    requestRealFrame: real.requestAnimationFrame,
    startAt(target) {
      now = target;
    },
    async runUntil(target) {
      await realRound();
      for (let next = nextUntil(target); next; next = nextUntil(target)) {
        fire(next);
        await realRound();
      }
      now = Math.max(now, target);
    },
    async drawn() {
      await realFrame();
      await realFrame();
      await realRound();
    },
  };
}

export function openRequests() {
  const open = new Map();
  const held = new Set();
  const watchers = new Set();
  let begun = 0;

  const counted = () => [...open].filter(([id]) => !held.has(id));
  const changed = () => watchers.forEach((look) => look());

  function end(id) {
    open.delete(id);
    held.delete(id);
  }

  const reactions = {
    "Network.requestWillBeSent"({ requestId, loaderId, request }) {
      begun += 1;
      open.set(requestId, { url: request.url, loaderId });
    },
    "Network.loadingFinished": ({ requestId }) => end(requestId),
    "Network.loadingFailed": ({ requestId }) => end(requestId),
    "Page.frameNavigated"({ frame }) {
      if (frame.parentId) return;
      for (const [id, { loaderId }] of open) if (loaderId !== frame.loaderId) end(id);
    },
  };

  return {
    begun: () => begun,
    urls: () => counted().map(([, { url }]) => url),
    none: () => counted().length === 0,
    whenNone: () =>
      new Promise((done) => {
        const look = () => {
          if (counted().length > 0) return;
          watchers.delete(look);
          done();
        };
        watchers.add(look);
        look();
      }),
    handle({ method, params }) {
      reactions[method]?.(params);
      changed();
    },
    hold(id) {
      held.add(id);
      changed();
    },
    letGo(id) {
      held.delete(id);
    },
  };
}

export const isDataRequest = (resourceType) => DATA_REQUESTS.includes(resourceType);

export function browserClock({ send, loads, onFinalPage, requests }) {
  const pageScripts = [];
  let target = null;
  let startScript = null;

  const addScript = async (source) => (await send("Page.addScriptToEvaluateOnNewDocument", { source })).identifier;
  const removeScript = (identifier) => send("Page.removeScriptToEvaluateOnNewDocument", { identifier });

  async function addPageScript(source) {
    pageScripts.push({ source, identifier: await addScript(source) });
  }

  async function startPagesAtTarget() {
    const previous = startScript;
    startScript = await addScript(`if (window === window.top) __testuhr.startAt(${target});`);
    if (previous) await removeScript(previous);
  }

  const assertStopped = () => assert.notEqual(target, null, "Die Uhr des Browsers läuft noch: zuerst uhr.anhalten() aufrufen, vor open()");

  async function anhalten({ frameMs = SMOOTH_FRAME_MS } = {}) {
    if (target !== null) return;
    assert.equal(loads(), 0, "Die Seite ist schon geladen und läuft in echter Zeit: uhr.anhalten() muss vor open() stehen");
    target = Date.now();
    await send("Network.enable");
    for (const { identifier } of pageScripts) await removeScript(identifier);
    await addScript(`(${installClock})(${target}, ${frameMs});`);
    for (const { source } of pageScripts) await addScript(source);
  }

  async function restUntilNothingBegins(abort) {
    for (;;) {
      await requests.whenNone();
      const before = requests.begun();
      await onFinalPage("__testuhr.drawn()");
      if (requests.none() && requests.begun() === before) return;
      abort.throwIfAborted();
    }
  }

  async function ruhe() {
    assertStopped();
    await warteAufErgebnis(() => `Ruhe im Browser, unbeantwortet: ${requests.urls().join(", ") || "nichts"}`, restUntilNothingBegins);
  }

  async function vorstellen(ms) {
    await ruhe();
    target += ms;
    await startPagesAtTarget();
    await onFinalPage(`__testuhr.runUntil(${target})`);
    await ruhe();
  }

  return { uhr: { anhalten, vorstellen }, ruhe, addPageScript, isStopped: () => target !== null };
}
