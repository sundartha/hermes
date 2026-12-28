import {
  buildConnecting, buildError, buildIdle, buildSuccess, classicCycle, olympianCycle, restState, REST_CHANNELS,
} from "./fluegel-zeitachse.ts";
import type { FluegelZustand } from "./fluegel-zeitachse.ts";
import {
  buildDeformContext, defaultGrid, deform, drawTriangle, goldTintAlpha, GOLD_RGB, LIFT_GAIN_PX,
  WING_CENTER_X, WING_CENTER_Y, WING_FIT,
} from "./fluegel-netz.ts";
import type { Tintendokument } from "./fluegel-netz.ts";

const AMBIENT_X_PX = 5;
const AMBIENT_Y_PX = 9;
const AMBIENT_ROT = 0.022;
const AMBIENT_X_TEMPO = 0.9;
const AMBIENT_Y_TEMPO = 1.7;
const AMBIENT_Y_PHASE = 1.3;
const AMBIENT_ROT_TEMPO = 0.6;
const FPS_CAP_DEFAULT = 30;
const DPR_CAP = 2;
const DEFAULT_SIZE_PX = 112;
const DEFAULT_STATUS = "idle";
const DEFAULT_PRESET = "classic";
const WING_CYCLE_SEC = 1.2;
const TAB_SWITCH_DT_CAP_SEC = 0.1;
export const FRAME_BUDGET_TOLERANCE = 0.9;
const INTERSECTION_THRESHOLD = 0.02;
const MS_JE_SEKUNDE = 1000;
const HALB = 2;
const PAIR = 2;
const ALPHA_STELLEN = 3;
const TERMINAL_WING_STATUSES = new Set(["success", "error"]);

type Zeichenflaeche = Parameters<typeof drawTriangle<Bild>>[0] & {
  fillStyle: unknown;
  globalCompositeOperation: string;
  clearRect(links: number, oben: number, breite: number, hoehe: number): void;
  fillRect(links: number, oben: number, breite: number, hoehe: number): void;
};

interface Bild {
  readonly complete: boolean;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  src: string;
  onload: unknown;
  addEventListener(art: "load", melde: () => void): void;
}

interface Leinwand {
  width: number;
  height: number;
  readonly style: object;
  readonly parentNode: unknown;
  setAttribute(name: string, wert: string): void;
  getContext(art: "2d"): Zeichenflaeche | null;
}

interface Wirt {
  readonly ownerDocument: Tintendokument<Bild>;
  appendChild(kind: Leinwand): unknown;
  removeChild(kind: Leinwand): unknown;
}

export interface Sicht {
  onScreen?: boolean;
  pageVisible?: boolean;
}

declare const window: { readonly devicePixelRatio: number; matchMedia(frage: string): { matches: boolean } };
declare const document: {
  readonly visibilityState: string;
  createElement(tag: "canvas"): Leinwand;
  addEventListener(art: "visibilitychange", melde: () => void): void;
  removeEventListener(art: "visibilitychange", melde: () => void): void;
};
declare const Image: new () => Bild;
declare const IntersectionObserver: new (
  melde: (eintraege: { isIntersecting: boolean }[]) => void,
  angaben: { threshold: number },
) => { observe(ziel: object): void; disconnect(): void };
declare function requestAnimationFrame(rueckruf: (jetzt: number) => void): number;
declare function cancelAnimationFrame(nummer: number): void;

export interface FluegelOptionen {
  size?: number;
  status?: string;
  still?: boolean;
  fpsCap?: number;
  grid?: { x: number; y: number };
  preset?: string;
  gold?: boolean;
  image?: Bild;
  src?: string;
}

export interface FluegelGriff {
  setStatus(status: string): void;
  haltStill(still: boolean): void;
  destroy(): void;
}

export type Kontext = ReturnType<typeof buildDeformContext<Bild>>;

export interface Buehne {
  readonly canvas: Leinwand;
  readonly ctx2d: Zeichenflaeche;
  readonly size: number;
  readonly dpr: number;
}

export function baueBuehne(host: Wirt, size: number): Buehne {
  const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(size * dpr);
  canvas.height = Math.round(size * dpr);
  Object.assign(canvas.style, { width: `${String(size)}px`, height: `${String(size)}px`, display: "block" });
  canvas.setAttribute("aria-hidden", "true");
  const ctx2d = canvas.getContext("2d");
  if (!ctx2d) throw new Error("HermesWingCanvas: 2D-Context nicht verfuegbar");
  host.appendChild(canvas);
  return { canvas, ctx2d, size, dpr };
}

function schwebung(sekunden: number): { ax: number; ay: number; sway: number } {
  return {
    ax: Math.sin(sekunden * AMBIENT_X_TEMPO) * AMBIENT_X_PX,
    ay: Math.sin(sekunden * AMBIENT_Y_TEMPO + AMBIENT_Y_PHASE) * AMBIENT_Y_PX,
    sway: Math.sin(sekunden * AMBIENT_ROT_TEMPO) * AMBIENT_ROT,
  };
}

function berechneBildschirm(buehne: Buehne, dctx: Kontext, lage: { zustand: FluegelZustand; sekunden: number | null }): void {
  const { zustand, sekunden } = lage;
  const scale = buehne.size / WING_FIT;
  const mitte = buehne.size / HALB;
  const liftPx = zustand.lift * LIFT_GAIN_PX * zustand.intensity;
  const { ax, ay, sway } = sekunden === null ? { ax: 0, ay: 0, sway: 0 } : schwebung(sekunden);
  const hx = -WING_CENTER_X + ax;
  const hy = -WING_CENTER_Y - liftPx + ay;
  const cos = Math.cos(sway);
  const sin = Math.sin(sway);
  const { live, scr, toWing } = dctx;
  deform(dctx, zustand, live);
  const punkt = new Float64Array(PAIR);
  for (let i = 0; i < dctx.cols * dctx.rows; i++) {
    const lx = (Number(live[i * PAIR]) * toWing + hx) * scale;
    const ly = (Number(live[i * PAIR + 1]) * toWing + hy) * scale;
    punkt[0] = mitte + (lx * cos - ly * sin);
    punkt[1] = mitte + (lx * sin + ly * cos);
    scr.set(punkt, i * PAIR);
  }
}

export function zeichne(buehne: Buehne, dctx: Kontext, gold: FluegelZustand | null): void {
  const { canvas, ctx2d, dpr } = buehne;
  const view = { scr: dctx.scr, img: dctx.img, dpr, width: dctx.img.naturalWidth, height: dctx.img.naturalHeight };
  ctx2d.setTransform(1, 0, 0, 1, 0, 0);
  ctx2d.clearRect(0, 0, canvas.width, canvas.height);
  ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  for (const tri of dctx.triangles) drawTriangle(ctx2d, tri, view);
  if (!gold) return;
  ctx2d.globalCompositeOperation = "source-atop";
  ctx2d.fillStyle = `rgba(${GOLD_RGB},${goldTintAlpha(gold).toFixed(ALPHA_STELLEN)})`;
  ctx2d.fillRect(0, 0, canvas.width, canvas.height);
  ctx2d.globalCompositeOperation = "source-over";
}

type Ablauf = ReturnType<typeof buildIdle>;

function arbeitsAblauf(zustand: FluegelZustand, preset: string): Ablauf {
  const ablauf = (preset === "olympian" ? olympianCycle : classicCycle)(zustand, 0);
  ablauf.repeatDelay = WING_CYCLE_SEC - ablauf.iterationDuration();
  return ablauf;
}

function statusAblauf(status: string, zustand: FluegelZustand, preset: string): Ablauf {
  if (status === "connecting") return buildConnecting(zustand);
  if (status === "working") return arbeitsAblauf(zustand, preset);
  if (status === "success") return buildSuccess(zustand);
  if (status === "error") return buildError(zustand);
  return buildIdle(zustand);
}

export function beobachte(host: object, melde: (sicht: Sicht) => void): () => void {
  const onVis = (): void => {
    melde({ pageVisible: document.visibilityState === "visible" });
  };
  document.addEventListener("visibilitychange", onVis);
  const observer = new IntersectionObserver(
    (entries) => {
      melde({ onScreen: entries.at(-1)?.isIntersecting ?? false });
    },
    { threshold: INTERSECTION_THRESHOLD },
  );
  observer.observe(host);
  return () => {
    observer.disconnect();
    document.removeEventListener("visibilitychange", onVis);
  };
}

export function ladeBild(opts: FluegelOptionen, bereit: (img: Bild) => void): void {
  const img = opts.image ?? new Image();
  const fertig = (): void => {
    bereit(img);
  };
  if (opts.image && img.complete && img.naturalWidth) {
    fertig();
  } else if (opts.image) {
    img.addEventListener("load", fertig);
  } else {
    img.onload = fertig;
    img.src = opts.src ?? "";
  }
}

class Fluegel implements FluegelGriff {
  private bewegung: string;
  private readonly preset: string;
  private readonly frameBudgetSec: number;
  private readonly reduce: boolean;
  private readonly buehne: Buehne;
  private readonly zustand = restState();
  private uhrBeginn: number;
  private stillSeit: number;
  private ablauf: Ablauf | null = null;
  private dctx: Kontext | null = null;
  private raf = 0;
  private running = false;
  private stopped = false;
  private still: boolean;
  private last = 0;
  private acc = 0;
  private onScreen = true;
  private pageVisible = document.visibilityState !== "hidden";
  private trenne: (() => void) | null = null;

  private readonly host: Wirt;
  private readonly opts: FluegelOptionen;

  constructor(host: Wirt, opts: FluegelOptionen) {
    this.host = host;
    this.opts = opts;
    this.bewegung = opts.status ?? DEFAULT_STATUS;
    this.still = opts.still ?? false;
    this.preset = opts.preset ?? DEFAULT_PRESET;
    this.frameBudgetSec = FRAME_BUDGET_TOLERANCE / (opts.fpsCap ?? FPS_CAP_DEFAULT);
    this.reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.buehne = baueBuehne(host, opts.size ?? DEFAULT_SIZE_PX);
    this.uhrBeginn = performance.now();
    this.stillSeit = this.uhrBeginn;
  }

  starte(): void {
    ladeBild(this.opts, (img) => {
      this.bildBereit(img);
    });
    if (this.reduce) return;
    this.trenne = beobachte(this.host, ({ onScreen = this.onScreen, pageVisible = this.pageVisible }) => {
      this.onScreen = onScreen;
      this.pageVisible = pageVisible;
      this.syncRun();
    });
  }

  setStatus(next: string): void {
    const changed = next !== this.bewegung;
    this.bewegung = next;
    if (this.dctx && changed) this.wendeStatusAn();
  }

  haltStill(still: boolean): void {
    if (still === this.still) return;
    const jetzt = performance.now();
    if (still) this.stillSeit = jetzt;
    else this.uhrBeginn += jetzt - this.stillSeit;
    this.still = still;
    this.syncRun();
  }

  destroy(): void {
    this.trenne?.();
    this.stopLoop();
    this.ablauf?.kill();
    const { canvas } = this.buehne;
    if (canvas.parentNode === this.host) this.host.removeChild(canvas);
  }

  private bildBereit(img: Bild): void {
    const { x: spalten, y: zeilen } = this.opts.grid ?? {};
    const grid = spalten && zeilen ? { spalten, zeilen } : defaultGrid(this.buehne.size);
    this.dctx = buildDeformContext(img, grid, this.host.ownerDocument);
    this.wendeStatusAn();
    if (this.still) this.zeigeBild();
  }

  private zeigeBild(): void {
    const { dctx, buehne, zustand } = this;
    if (!dctx) return;
    const jetzt = this.still ? this.stillSeit : performance.now();
    const sekunden = this.reduce ? null : (jetzt - this.uhrBeginn) / MS_JE_SEKUNDE;
    berechneBildschirm(buehne, dctx, { zustand, sekunden });
    zeichne(buehne, dctx, this.opts.gold ? zustand : null);
  }

  private fertigGespielt(): boolean {
    const { ablauf } = this;
    return TERMINAL_WING_STATUSES.has(this.bewegung) && !!ablauf && ablauf.time >= ablauf.iterationDuration();
  }

  private readonly frame = (now: number): void => {
    const dt = Math.min((now - this.last) / MS_JE_SEKUNDE, TAB_SWITCH_DT_CAP_SEC);
    this.last = now;
    this.acc += dt;
    if (this.acc < this.frameBudgetSec) {
      this.raf = requestAnimationFrame(this.frame);
      return;
    }
    this.ablauf?.step(this.acc);
    this.acc = 0;
    this.zeigeBild();
    if (this.fertigGespielt()) {
      this.running = false;
      this.raf = 0;
      this.stopped = true;
      return;
    }
    this.raf = requestAnimationFrame(this.frame);
  };

  private startLoop(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.acc = 0;
    this.raf = requestAnimationFrame(this.frame);
  }

  private stopLoop(): void {
    if (!this.running) return;
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private syncRun(): void {
    if (!this.dctx || this.reduce || this.stopped) return;
    if (this.onScreen && this.pageVisible && !this.still) this.startLoop();
    else this.stopLoop();
  }

  private wendeStatusAn(): void {
    Object.assign(this.zustand, { beat: 0, rootRotation: 0 });
    this.ablauf?.kill();
    this.ablauf = statusAblauf(this.bewegung, this.zustand, this.preset);
    this.ablauf.timeScale(this.zustand.speed);
    this.ablauf.play(0);
    this.stopped = false;
    if (!this.reduce) {
      this.syncRun();
      return;
    }
    Object.assign(this.zustand, REST_CHANNELS);
    this.ablauf = null;
    this.zeigeBild();
  }
}

export function mount(host: Wirt, opts: FluegelOptionen = {}): FluegelGriff {
  const fluegel = new Fluegel(host, opts);
  fluegel.starte();
  return {
    setStatus: (status) => {
      fluegel.setStatus(status);
    },
    haltStill: (still) => {
      fluegel.haltStill(still);
    },
    destroy: () => {
      fluegel.destroy();
    },
  };
}
