import { after, test } from "node:test";
import assert from "node:assert/strict";
import { alsGlobal } from "../helpers/fluegel-browser.js";

const MODUL = "src/ui/widgets/gemeinsam/fluegel-animation.ts";
const modul = await import("../../src/ui/widgets/gemeinsam/fluegel-animation.ts").catch(() => ({}));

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
  const calls = { clearRect: 0 };
  return {
    calls,
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, clip() {},
    setTransform() {},
    clearRect() { calls.clearRect += 1; },
    drawImage() {},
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
  reduce = false, size, fpsCap, dpr = 1,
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
    src: "data:image/png;base64,x", size, fpsCap,
  });

  return { handle, raf, ctx2d, canvas, doc, host, io, clockRef };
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
  const { raf, ctx2d, io } = mountInSandbox({ reduce: true });
  assert.equal(raf.pendingCount(), 0, "reduced motion -> nie eine rAF-Anfrage");
  assert.equal(ctx2d.calls.clearRect, 1, "genau EIN statisches Render der Ruhepose");
  assert.equal(io.store.instance, null, "IntersectionObserver wird bei reduced motion gar nicht erst erstellt");
});

test("T-wing-mount-destroy: raeumt Loop, Observer und Canvas auf", () => {
  const { raf, io, handle, canvas, host } = mountInSandbox();
  assert.equal(host.children.includes(canvas), true, "Canvas haengt im Host");
  handle.destroy();
  assert.equal(raf.pendingCount(), 0, "destroy() stoppt eine laufende Schleife");
  assert.equal(io.store.disconnected, true, "IntersectionObserver wird disconnected");
  assert.equal(host.children.includes(canvas), false, "Canvas wird aus dem Host entfernt");
});

test("T-wing-mount-pixeldichte: Auf einem Bildschirm mit dreifacher Pixeldichte wird der Flügel nur mit doppelter Auflösung gezeichnet", () => {
  const { canvas } = mountInSandbox({ size: 200, dpr: 3 });
  assert.deepEqual(
    { breite: canvas.width, hoehe: canvas.height, anzeigebreite: canvas.style.width, anzeigehoehe: canvas.style.height },
    { breite: 400, hoehe: 400, anzeigebreite: "200px", anzeigehoehe: "200px" },
  );
});

test("T-wing-mount-bildrate: Bei höchstens fünf Bildern je Sekunde zeichnet der Flügel nach 100 ms noch nicht, nach 200 ms schon", () => {
  const { raf, ctx2d, clockRef } = mountInSandbox({ fpsCap: 5 });

  clockRef.value += 100;
  raf.fire(clockRef.value);
  assert.equal(ctx2d.calls.clearRect, 0, "gezeichnete Bilder nach 100 ms");

  clockRef.value += 100;
  raf.fire(clockRef.value);
  assert.equal(ctx2d.calls.clearRect, 1, "gezeichnete Bilder nach 200 ms");
});
