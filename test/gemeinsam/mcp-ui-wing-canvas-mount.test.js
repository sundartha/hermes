import { after, test } from "node:test";
import assert from "node:assert/strict";
import { alsGlobal, fingerabdruck, fluegelBrowser } from "../helpers/fluegel-browser.js";

const MODUL = "src/ui/widgets/gemeinsam/fluegel-animation.ts";
const modul = await import("../../src/ui/widgets/gemeinsam/fluegel-animation.ts").catch(() => ({}));

const FPS_CAP_DEFAULT = 30;
const FRAME_BUDGET_MS = 1000 / FPS_CAP_DEFAULT;
const KARTE_PX = 112;
const SCHRITT_IM_SCHLAG_MS = 100;

let browserZuruecksetzen = () => {};
after(() => browserZuruecksetzen());

function makeRafHarness() {
  let nextId = 1;
  const pending = new Map();
  return {
    requestAnimationFrame(fn) {
      const id = nextId++;
      pending.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      pending.delete(id);
    },
    pendingCount() {
      return pending.size;
    },
    fire(now) {
      const [[id, fn]] = pending;
      pending.delete(id);
      fn(now);
    },
  };
}

function makeCtx2dSpy() {
  const calls = { clearRect: 0, drawImage: 0, fillRect: 0, fillRectFillStyle: null, fillRectComposite: null };
  return {
    calls,
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, clip() {},
    setTransform() {},
    clearRect() { calls.clearRect += 1; },
    drawImage() { calls.drawImage += 1; },
    fillRect() {
      calls.fillRect += 1;
      calls.fillRectFillStyle = this.fillStyle;
      calls.fillRectComposite = this.globalCompositeOperation;
    },
    fillStyle: "",
    globalCompositeOperation: "",
  };
}

function makeFakeCanvas(ctx2d) {
  return {
    style: {},
    parentNode: null,
    setAttribute() {},
    getContext() { return ctx2d; },
  };
}

function makeFakeHost() {
  return {
    children: [],
    appendChild(el) { el.parentNode = this; this.children.push(el); return el; },
    removeChild(el) { this.children = this.children.filter((c) => c !== el); el.parentNode = null; return el; },
  };
}

function makeFakeDocument(canvas) {
  let visibilityState = "visible";
  let visHandler = null;
  return {
    get visibilityState() { return visibilityState; },
    setVisibility(v) { visibilityState = v; if (visHandler) visHandler(); },
    createElement() { return canvas; },
    addEventListener(type, handler) { if (type === "visibilitychange") visHandler = handler; },
    removeEventListener(type, handler) { if (type === "visibilitychange" && visHandler === handler) visHandler = null; },
  };
}

function makeFakeImage() {
  function FakeImage() {
    this.naturalWidth = 200;
    this.naturalHeight = 400;
    this._src = "";
  }
  Object.defineProperty(FakeImage.prototype, "src", {
    get() { return this._src; },
    set(v) { this._src = v; if (typeof this.onload === "function") this.onload(); },
  });
  return FakeImage;
}

function makeIntersectionObserverHarness() {
  const store = { instance: null, disconnected: false };
  function FakeIntersectionObserver(callback) {
    this.callback = callback;
    store.instance = this;
  }
  FakeIntersectionObserver.prototype.observe = function () {};
  FakeIntersectionObserver.prototype.disconnect = function () { store.disconnected = true; };
  return { FakeIntersectionObserver, store };
}

function mountInSandbox({
  reduce = false, status = "idle", gold,
  preset, size, grid, fpsCap, dpr = 1,
} = {}) {
  assert.equal(typeof modul.mount, "function", `${MODUL} stellt mount(host, opts) bereit, die Flügel-Animation der Widgets`);
  const raf = makeRafHarness();
  const ctx2d = makeCtx2dSpy();
  const canvas = makeFakeCanvas(ctx2d);
  const doc = makeFakeDocument(canvas);
  const host = makeFakeHost();
  const io = makeIntersectionObserverHarness();
  const clockRef = { value: 1000 };

  browserZuruecksetzen();
  browserZuruecksetzen = alsGlobal({
    document: doc,
    performance: { now: () => clockRef.value },
    devicePixelRatio: dpr,
    matchMedia: () => ({ matches: reduce }),
    Image: makeFakeImage(),
    IntersectionObserver: io.FakeIntersectionObserver,
    requestAnimationFrame: raf.requestAnimationFrame,
    cancelAnimationFrame: raf.cancelAnimationFrame,
  });

  const handle = modul.mount(host, {
    src: "data:image/png;base64,x", status, gold, preset, size, grid, fpsCap,
  });

  return { handle, raf, ctx2d, canvas, doc, host, io, clockRef };
}

function zeichnungImSchlag(preset) {
  assert.equal(typeof modul.mount, "function", `${MODUL} stellt mount(host, opts) bereit, die Flügel-Animation der Widgets`);
  const browser = fluegelBrowser();
  const zuruecksetzen = alsGlobal(browser.fenster);
  try {
    modul.mount(browser.host, { image: browser.bild, status: "working", preset, size: KARTE_PX });
    return fingerabdruck([browser.bisher(), browser.naechstesBild(SCHRITT_IM_SCHLAG_MS)]);
  } finally {
    zuruecksetzen();
  }
}

test("T-wing-mount-canvas: Canvas wird sofort dimensioniert, unabhaengig vom Bild-Load", () => {
  const { canvas } = mountInSandbox();
  assert.equal(canvas.width, 112, "DEFAULT_SIZE_PX * dpr(1)");
  assert.equal(canvas.height, 112);
  assert.equal(canvas.style.width, "112px");
});

test("T-wing-mount-framecap: Frames unterhalb des Budgets werden uebersprungen, keine Neu-Zeichnung", () => {
  const { raf, ctx2d, clockRef } = mountInSandbox();
  assert.equal(raf.pendingCount(), 1, "nach mount() laeuft die Schleife bereits (Bild synchron geladen)");

  clockRef.value += 10;
  raf.fire(clockRef.value);
  assert.equal(ctx2d.calls.clearRect, 0, "1. Schritt (10ms) < Budget -> kein Render");
  assert.equal(raf.pendingCount(), 1, "aber die Schleife plant sich neu");

  clockRef.value += 10;
  raf.fire(clockRef.value);
  assert.equal(ctx2d.calls.clearRect, 0, "2. Schritt (kumuliert 20ms) < Budget -> immer noch kein Render");

  clockRef.value += 15;
  raf.fire(clockRef.value);
  assert.equal(ctx2d.calls.clearRect, 1, "kumuliert 35ms >= Budget -> jetzt wird gezeichnet");
});

test("T-wing-mount-terminal: success/error stoppen die Schleife, sobald die Timeline fertig ist", () => {
  const { raf, clockRef } = mountInSandbox({ status: "success" });
  assert.equal(raf.pendingCount(), 1, "Loop startet fuer den success-Status");

  let iterations = 0;
  while (raf.pendingCount() > 0 && iterations < 20) {
    clockRef.value += 100;
    raf.fire(clockRef.value);
    iterations += 1;
  }
  assert.equal(raf.pendingCount(), 0, "Terminal-Stop: keine weitere rAF-Anfrage nach Timeline-Ende");
  assert.ok(iterations < 20, "Timeline ist tatsaechlich fertig geworden, nicht die Schleifen-Grenze erreicht");
});

test("T-wing-mount-visibility: IntersectionObserver-Wechsel stoppt/startet die Schleife", () => {
  const { raf, io } = mountInSandbox();
  assert.equal(raf.pendingCount(), 1, "sichtbar + on-screen -> Loop laeuft");

  io.store.instance.callback([{ isIntersecting: false }]);
  assert.equal(raf.pendingCount(), 0, "aus dem Sichtfeld -> Loop gestoppt (cancelAnimationFrame)");

  io.store.instance.callback([{ isIntersecting: true }]);
  assert.equal(raf.pendingCount(), 1, "zurueck im Sichtfeld -> Loop startet erneut");
});

test("T-wing-mount-visibility: Tab-Wechsel (visibilitychange) stoppt/startet die Schleife", () => {
  const { raf, doc } = mountInSandbox();
  assert.equal(raf.pendingCount(), 1);

  doc.setVisibility("hidden");
  assert.equal(raf.pendingCount(), 0, "Tab im Hintergrund -> Loop gestoppt");

  doc.setVisibility("visible");
  assert.equal(raf.pendingCount(), 1, "Tab wieder im Vordergrund -> Loop startet erneut");
});

test("T-wing-mount-reduced-motion: statische Ruhepose, KEINE rAF-Schleife, kein IntersectionObserver", () => {
  const { raf, ctx2d, io, handle } = mountInSandbox({ reduce: true, status: "working" });
  assert.equal(raf.pendingCount(), 0, "reduced motion -> nie eine rAF-Anfrage");
  assert.equal(ctx2d.calls.clearRect, 1, "genau EIN statisches Render der Ruhepose");
  assert.equal(io.store.instance, null, "IntersectionObserver wird bei reduced motion gar nicht erst erstellt");

  handle.setStatus("success");
  assert.equal(raf.pendingCount(), 0, "auch nach setStatus() keine Schleife bei reduced motion");
  assert.equal(ctx2d.calls.clearRect, 2, "erneutes statisches Render nach dem Status-Wechsel");
});

test("T-wing-mount-destroy: raeumt Loop, Observer und Canvas auf", () => {
  const { raf, io, handle, canvas, host } = mountInSandbox();
  assert.equal(host.children.includes(canvas), true, "Canvas haengt im Host");
  handle.destroy();
  assert.equal(raf.pendingCount(), 0, "destroy() stoppt eine laufende Schleife");
  assert.equal(io.store.disconnected, true, "IntersectionObserver wird disconnected");
  assert.equal(host.children.includes(canvas), false, "Canvas wird aus dem Host entfernt");
});

test("T-wing-mount-gold: opts.gold=true zeichnet genau einen Gold-Tint-Layer (H2-S1)", () => {
  const { raf, ctx2d, clockRef } = mountInSandbox({ gold: true });
  assert.equal(raf.pendingCount(), 1, "Loop laeuft (idle-Status, kein reduced motion)");

  clockRef.value += FRAME_BUDGET_MS + 5;
  raf.fire(clockRef.value);

  assert.equal(ctx2d.calls.fillRect, 1, "applyGoldTint() zeichnet genau einen Fill-Layer pro Render");
  assert.equal(
    ctx2d.calls.fillRectFillStyle,
    "rgba(230,190,92,0.350)",
    "fillStyle = HERMES_GOLD als rgb-Tripel + goldTintAlpha (idle-Settle-Phase: flap/lift=0 -> Basis-Alpha GOLD_STRENGTH)",
  );
  assert.equal(ctx2d.calls.fillRectComposite, "source-atop", "der Fill laeuft mit source-atop, faerbt also nur bereits gezeichnete Wing-Pixel");
  assert.equal(ctx2d.globalCompositeOperation, "source-over", "Composite-Mode wird nach dem Tint wieder zurueckgesetzt");
});

test("T-wing-mount-gold-aus: ohne Option gold zeichnet die Engine keine Goldschicht", () => {
  const { raf, ctx2d, clockRef } = mountInSandbox();
  clockRef.value += FRAME_BUDGET_MS + 5;
  raf.fire(clockRef.value);
  assert.equal(ctx2d.calls.clearRect, 1, "das Bild wurde gezeichnet");
  assert.equal(ctx2d.calls.fillRect, 0, "ohne opts.gold keine Goldschicht (Standard aus, kein Widget setzt sie)");
});

test("T-wing-mount-preset-olympian: preset='olympian' zeichnet mitten im Schlag wie die bisherige Engine", () => {
  assert.equal(
    zeichnungImSchlag("olympian"),
    "b75ab96d12b823880b797b7a65906d03bbe208c362fb5e713ffaa1151ca9e575",
    "Canvas-Aufrufe nach 100 ms working mit olympianCycle gleichen den eingefrorenen Werten",
  );
});

test("T-wing-mount-preset-classic: preset='classic' zeichnet mitten im Schlag wie die bisherige Engine", () => {
  assert.equal(
    zeichnungImSchlag("classic"),
    "702b03efdddcc0c01ead80a4b22961f2e4d6dadde3811396a7280d5b88db31b0",
    "Canvas-Aufrufe nach 100 ms working mit classicCycle gleichen den eingefrorenen Werten",
  );
});

test("T-wing-mount-terminal-error: status='error' stoppt die Schleife, sobald die Timeline fertig ist", () => {
  const { raf, clockRef } = mountInSandbox({ status: "error" });
  assert.equal(raf.pendingCount(), 1, "Loop startet fuer den error-Status");

  let iterations = 0;
  while (raf.pendingCount() > 0 && iterations < 20) {
    clockRef.value += 100;
    raf.fire(clockRef.value);
    iterations += 1;
  }
  assert.equal(raf.pendingCount(), 0, "Terminal-Stop: keine weitere rAF-Anfrage nach Timeline-Ende");
  assert.ok(iterations < 20, "Timeline ist tatsaechlich fertig geworden, nicht die Schleifen-Grenze erreicht");
});

test("T-wing-mount-options: Nicht-Default size/grid/fpsCap werden uebernommen (H2-S1 Runde 3, T1c)", () => {
  const grid = { x: 2, y: 3 };
  const { canvas, ctx2d, raf, clockRef } = mountInSandbox({ size: 200, grid, fpsCap: 5, dpr: 3 });

  assert.equal(canvas.width, 400, "DPR wird bei DPR_CAP=2 gekappt statt die volle devicePixelRatio(3) zu uebernehmen");
  assert.equal(canvas.height, 400);
  assert.equal(canvas.style.width, "200px", "CSS-Groesse folgt der logischen size, nicht der physischen Canvas-Dimension");

  assert.equal(raf.pendingCount(), 1, "Loop laeuft (idle-Status, kein reduced motion)");

  clockRef.value += 100;
  raf.fire(clockRef.value);
  assert.equal(ctx2d.calls.clearRect, 0, "1. Schritt (100ms) < konfiguriertes Budget (200ms) -> kein Render");

  clockRef.value += 100;
  raf.fire(clockRef.value);
  assert.equal(ctx2d.calls.clearRect, 1, "kumuliert 200ms >= konfiguriertes Budget -> jetzt wird gezeichnet");

  assert.equal(ctx2d.calls.drawImage, 12, "explizites Gitter wurde uebernommen, nicht defaultGrid(size=200)=GRID_FINE(16x24)");
});
