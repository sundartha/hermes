const WING_BBOX = { minX: 97, maxX: 404, minY: 21, maxY: 455 };
const WING_FILL = 0.92;
const HALB = 2;
export const WING_CENTER_X: number = (WING_BBOX.minX + WING_BBOX.maxX) / HALB;
export const WING_CENTER_Y: number = (WING_BBOX.minY + WING_BBOX.maxY) / HALB;
export const WING_FIT: number = Math.max(WING_BBOX.maxX - WING_BBOX.minX, WING_BBOX.maxY - WING_BBOX.minY) / WING_FILL;
const WING_IMAGE_BASE_PX = 500;
export const DEFAULT_ROOT: Readonly<{ anteilX: number; anteilY: number }> = { anteilX: 0.23, anteilY: 0.88 };
export const LIFT_GAIN_PX = 30;

const BEAT_GAIN = 0.33;
const FLAP_GAIN = 0.26;
const BEND_GAIN = 0.24;
const TIPLAG_GAIN = 0.22;
const ROOT_ROT_GAIN = 0.22;
const COMPRESS_GAIN = 0.28;
const MIN_COMPRESS_FACTOR = 0.55;
const NORMALIZE_HEADROOM = 0.85;
const WEIGHT_EXPONENT = 1.7;
const TIP_BAND_START = 0.45;
const SMOOTHSTEP_SQUARE_GAIN = 3;
const SMOOTHSTEP_CUBE_GAIN = 2;

const SEAM_PAD = 0.75;
const HERMES_GOLD = "#e6be5c";
const GOLD_STRENGTH = 0.35;
const GOLD_PULSE_GAIN = 0.25;
const GRID_FINE = { spalten: 16, zeilen: 24 };
const GRID_COARSE = { spalten: 8, zeilen: 12 };
const COARSE_MAX_SIZE_PX = 96;

const PAIR = 2;
const TRIPLE = 3;
const RGBA_STRIDE = 4;
const ALPHA_OFFSET = 3;
const EDGE_PX = 2;
const INK_PAD_PX = 4;
const HEX_RADIX = 16;
const BYTE_MASK = 0xff;
const RED_SHIFT = 16;
const GREEN_SHIFT = 8;

type Gitter = Readonly<{ spalten: number; zeilen: number }>;
type Koeffizienten = [number, number, number];

interface Kanalzustand {
  readonly beat: number;
  readonly flap: number;
  readonly bend: number;
  readonly compression: number;
  readonly tipLag: number;
  readonly lift: number;
  readonly rootRotation: number;
  readonly intensity: number;
}
interface Gewichte {
  weights: Float32Array;
  weightsTip: Float32Array;
}
interface Netzruhe extends Readonly<Gewichte> {
  readonly original: Float32Array;
  readonly rootX: number;
  readonly rootY: number;
}
interface Ecke {
  px: number;
  py: number;
}
interface Dreieck {
  verts: number[];
  src: Ecke[];
  center: Ecke;
  coefA: Koeffizienten;
  coefC: Koeffizienten;
  coefE: Koeffizienten;
}
interface Tinte {
  data: Uint8ClampedArray;
  cols: number;
  rows: number;
}
interface Rahmen {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface Netzaufbau {
  readonly grid: Gitter;
  readonly ink: Tinte | null;
  readonly width: number;
  readonly height: number;
}
interface Bildquelle {
  readonly naturalWidth: number;
  readonly naturalHeight: number;
}
interface Leseflaeche<Bild> {
  drawImage(bild: Bild, links: number, oben: number): void;
  getImageData(links: number, oben: number, breite: number, hoehe: number): { data: Uint8ClampedArray };
}
export interface Tintendokument<Bild> {
  createElement(tag: "canvas"): { width: number; height: number; getContext(art: "2d"): Leseflaeche<Bild> | null };
}
interface Zeichenflaeche<Bild> {
  save(): void;
  restore(): void;
  beginPath(): void;
  closePath(): void;
  clip(): void;
  lineTo(links: number, oben: number): void;
  setTransform(a11: number, a12: number, a21: number, a22: number, links: number, oben: number): void;
  drawImage(
    bild: Bild,
    quelleLinks: number, quelleOben: number, quelleBreite: number, quelleHoehe: number,
    zielLinks: number, zielOben: number, zielBreite: number, zielHoehe: number,
  ): void;
}
interface Bildschirm<Bild> {
  readonly scr: Float32Array;
  readonly img: Bild;
  readonly dpr: number;
  readonly width: number;
  readonly height: number;
}
interface Verformungskontext<Bild> extends Netzruhe {
  img: Bild;
  toWing: number;
  cols: number;
  rows: number;
  live: Float32Array;
  scr: Float32Array;
  triangles: Dreieck[];
}

const DST = new Float64Array(TRIPLE * PAIR);
const PUSH = new Float64Array(TRIPLE);
const BOX = { left: 0, top: 0, width: 0, height: 0 };
const PUNKT = new Float64Array(PAIR);

function wertAn(werte: ArrayLike<number>, stelle: number): number {
  return Number(werte[stelle]);
}

export function smoothstep(anfang: number, ende: number, wert: number): number {
  const anteil = Math.min(1, Math.max(0, (wert - anfang) / (ende - anfang)));
  return anteil * anteil * (SMOOTHSTEP_SQUARE_GAIN - SMOOTHSTEP_CUBE_GAIN * anteil);
}

export function buildWeights(original: Float32Array, rootX: number, rootY: number): Gewichte {
  const count = original.length / PAIR;
  const weights = new Float32Array(count);
  const weightsTip = new Float32Array(count);
  const distanz = (i: number): number =>
    Math.hypot(wertAn(original, i * PAIR) - rootX, wertAn(original, i * PAIR + 1) - rootY);
  let maxDist = 0;
  for (let i = 0; i < count; i++) maxDist = Math.max(maxDist, distanz(i));
  const norm = maxDist * NORMALIZE_HEADROOM || 1;
  for (let i = 0; i < count; i++) {
    const raw = Math.min(1, distanz(i) / norm);
    weights.set([Math.pow(raw, WEIGHT_EXPONENT)], i);
    weightsTip.set([smoothstep(TIP_BAND_START, 1, raw)], i);
  }
  return { weights, weightsTip };
}

export function deform(ctx: Netzruhe, zustand: Kanalzustand, out: Float32Array): void {
  const { original, weights, weightsTip, rootX, rootY } = ctx;
  const count = original.length / PAIR;
  const amp = zustand.intensity;
  const baseAngle = zustand.rootRotation * ROOT_ROT_GAIN;
  for (let i = 0; i < count; i++) {
    const gewicht = wertAn(weights, i);
    const spitze = wertAn(weightsTip, i);
    const angle = baseAngle + amp * (zustand.beat * BEAT_GAIN + zustand.flap * FLAP_GAIN * gewicht +
      zustand.bend * BEND_GAIN * gewicht * gewicht + zustand.tipLag * TIPLAG_GAIN * spitze);
    const cf = Math.max(MIN_COMPRESS_FACTOR, 1 - zustand.compression * COMPRESS_GAIN * amp * gewicht);
    const dx = (wertAn(original, i * PAIR) - rootX) * cf;
    const dy = (wertAn(original, i * PAIR + 1) - rootY) * cf;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    PUNKT[0] = rootX + (dx * cos - dy * sin);
    PUNKT[1] = rootY + (dx * sin + dy * cos);
    out.set(PUNKT, i * PAIR);
  }
}

function combine(coef: Koeffizienten, offset: number): number {
  return coef[0] * wertAn(DST, offset) + coef[1] * wertAn(DST, offset + PAIR) + coef[2] * wertAn(DST, offset + PAIR + PAIR);
}

function loadCorners(scr: Float32Array, verts: number[]): { cx: number; cy: number } {
  verts.forEach((vert, j) => {
    DST[j * PAIR] = wertAn(scr, vert);
    DST[j * PAIR + 1] = wertAn(scr, vert + 1);
  });
  const cx = (wertAn(DST, 0) + wertAn(DST, PAIR) + wertAn(DST, PAIR + PAIR)) / TRIPLE;
  const cy = (wertAn(DST, 1) + wertAn(DST, PAIR + 1) + wertAn(DST, PAIR + PAIR + 1)) / TRIPLE;
  for (let j = 0; j < TRIPLE; j++) {
    PUSH[j] = 1 + SEAM_PAD / (Math.hypot(wertAn(DST, j * PAIR) - cx, wertAn(DST, j * PAIR + 1) - cy) || 1);
  }
  return { cx, cy };
}

function sourceBox(tri: Dreieck, view: Bildschirm<unknown>): void {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  tri.src.forEach((ecke, j) => {
    const sx = tri.center.px + (ecke.px - tri.center.px) * wertAn(PUSH, j);
    const sy = tri.center.py + (ecke.py - tri.center.py) * wertAn(PUSH, j);
    minX = Math.min(minX, sx);
    maxX = Math.max(maxX, sx);
    minY = Math.min(minY, sy);
    maxY = Math.max(maxY, sy);
  });
  BOX.left = Math.max(0, Math.floor(minX - EDGE_PX));
  BOX.top = Math.max(0, Math.floor(minY - EDGE_PX));
  BOX.width = Math.min(view.width, Math.ceil(maxX + EDGE_PX)) - BOX.left;
  BOX.height = Math.min(view.height, Math.ceil(maxY + EDGE_PX)) - BOX.top;
}

export function drawTriangle<Bild>(ctx: Zeichenflaeche<Bild>, tri: Dreieck, view: Bildschirm<Bild>): void {
  const middle = loadCorners(view.scr, tri.verts);
  sourceBox(tri, view);
  if (BOX.width <= 0 || BOX.height <= 0) return;
  ctx.save();
  ctx.beginPath();
  for (let j = 0; j < TRIPLE; j++) {
    ctx.lineTo(
      middle.cx + (wertAn(DST, j * PAIR) - middle.cx) * wertAn(PUSH, j),
      middle.cy + (wertAn(DST, j * PAIR + 1) - middle.cy) * wertAn(PUSH, j),
    );
  }
  ctx.closePath();
  ctx.clip();
  const dpr = view.dpr;
  ctx.setTransform(
    combine(tri.coefA, 0) * dpr, combine(tri.coefA, 1) * dpr,
    combine(tri.coefC, 0) * dpr, combine(tri.coefC, 1) * dpr,
    combine(tri.coefE, 0) * dpr, combine(tri.coefE, 1) * dpr);
  ctx.drawImage(view.img, BOX.left, BOX.top, BOX.width, BOX.height, BOX.left, BOX.top, BOX.width, BOX.height);
  ctx.restore();
}

export function hexToRgb(hex: string): string {
  const bigint = parseInt(hex.replace("#", ""), HEX_RADIX);
  const rot = (bigint >> RED_SHIFT) & BYTE_MASK;
  const gruen = (bigint >> GREEN_SHIFT) & BYTE_MASK;
  const blau = bigint & BYTE_MASK;
  return [rot, gruen, blau].join(",");
}

export const GOLD_RGB: string = hexToRgb(HERMES_GOLD);

export function defaultGrid(size: number): Gitter {
  return size <= COARSE_MAX_SIZE_PX ? GRID_COARSE : GRID_FINE;
}

export function readInk<Bild extends Bildquelle>(img: Bild, doc: Tintendokument<Bild>): Tinte | null {
  try {
    const layer = doc.createElement("canvas");
    layer.width = img.naturalWidth;
    layer.height = img.naturalHeight;
    const layerCtx = layer.getContext("2d");
    if (!layerCtx) return null;
    layerCtx.drawImage(img, 0, 0);
    return { data: layerCtx.getImageData(0, 0, layer.width, layer.height).data, cols: layer.width, rows: layer.height };
  } catch {
    return null;
  }
}

function hasInk(ink: Tinte | null, rect: Rahmen): boolean {
  if (!ink) return true;
  const rowEnd = Math.min(ink.rows, Math.ceil(rect.bottom));
  const colEnd = Math.min(ink.cols, Math.ceil(rect.right));
  for (let row = Math.max(0, Math.floor(rect.top)); row < rowEnd; row++) {
    for (let col = Math.max(0, Math.floor(rect.left)); col < colEnd; col++) {
      if (ink.data[(row * ink.cols + col) * RGBA_STRIDE + ALPHA_OFFSET]) return true;
    }
  }
  return false;
}

function cornerOf(original: Float32Array, vertex: number): Ecke {
  return { px: wertAn(original, vertex * PAIR), py: wertAn(original, vertex * PAIR + 1) };
}

export function makeTriangle(original: Float32Array, vertices: [number, number, number]): Dreieck | null {
  const [v0, v1, v2] = vertices;
  const p0 = cornerOf(original, v0);
  const p1 = cornerOf(original, v1);
  const p2 = cornerOf(original, v2);
  const den = p0.px * (p1.py - p2.py) - p1.px * (p0.py - p2.py) + p2.px * (p0.py - p1.py);
  if (!den) return null;
  return {
    verts: vertices.map((vertex) => vertex * PAIR),
    src: [p0, p1, p2],
    center: { px: (p0.px + p1.px + p2.px) / TRIPLE, py: (p0.py + p1.py + p2.py) / TRIPLE },
    coefA: [(p1.py - p2.py) / den, (p2.py - p0.py) / den, (p0.py - p1.py) / den],
    coefC: [(p2.px - p1.px) / den, (p0.px - p2.px) / den, (p1.px - p0.px) / den],
    coefE: [(p1.px * p2.py - p2.px * p1.py) / den, (p2.px * p0.py - p0.px * p2.py) / den, (p0.px * p1.py - p1.px * p0.py) / den],
  };
}

export function buildTriangles(layout: Netzaufbau, original: Float32Array): Dreieck[] {
  const { grid, ink, width, height } = layout;
  const cols = grid.spalten + 1;
  const triangles: (Dreieck | null)[] = [];
  for (let row = 0; row < grid.zeilen; row++) {
    for (let col = 0; col < grid.spalten; col++) {
      const rect = {
        left: (col / grid.spalten) * width - INK_PAD_PX, top: (row / grid.zeilen) * height - INK_PAD_PX,
        right: ((col + 1) / grid.spalten) * width + INK_PAD_PX, bottom: ((row + 1) / grid.zeilen) * height + INK_PAD_PX,
      };
      if (!hasInk(ink, rect)) continue;
      const corner = row * cols + col;
      const opposite = corner + cols + 1;
      triangles.push(makeTriangle(original, [corner, corner + 1, opposite]), makeTriangle(original, [corner, opposite, corner + cols]));
    }
  }
  return triangles.filter((dreieck) => dreieck !== null);
}

export function buildDeformContext<Bild extends Bildquelle>(
  img: Bild, grid: Gitter & { readonly wurzel?: typeof DEFAULT_ROOT }, doc: Tintendokument<Bild>,
): Verformungskontext<Bild> {
  const { wurzel = DEFAULT_ROOT } = grid;
  const imgW = img.naturalWidth;
  const imgH = img.naturalHeight;
  const cols = grid.spalten + 1;
  const rows = grid.zeilen + 1;
  const vcount = cols * rows;
  const original = new Float32Array(vcount * PAIR);
  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      original.set([(gx / grid.spalten) * imgW, (gy / grid.zeilen) * imgH], (gy * cols + gx) * PAIR);
    }
  }
  const rootX = wurzel.anteilX * imgW;
  const rootY = wurzel.anteilY * imgH;
  const { weights, weightsTip } = buildWeights(original, rootX, rootY);
  return {
    img, toWing: imgW ? WING_IMAGE_BASE_PX / imgW : 1, cols, rows,
    original, live: original.slice(), scr: new Float32Array(vcount * PAIR),
    weights, weightsTip, rootX, rootY,
    triangles: buildTriangles({ grid, ink: readInk(img, doc), width: imgW, height: imgH }, original),
  };
}

export function goldTintAlpha(zustand: Pick<Kanalzustand, "flap" | "lift">): number {
  const pulse = Math.max(zustand.flap, zustand.lift, 0);
  return Math.min(1, Math.max(0, GOLD_STRENGTH + GOLD_PULSE_GAIN * pulse));
}
