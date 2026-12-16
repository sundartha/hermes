import assert from "node:assert/strict";
import { test } from "node:test";

const MODUL = "src/ui/widgets/gemeinsam/fluegel-netz.ts";
const GENAUIGKEIT = 1e-8;
const BILD_BREITE_PX = 100;
const BILD_HOEHE_PX = 80;
const ZWEI_MAL_ZWEI = { spalten: 2, zeilen: 2 };
const WURZEL_X_PX = 23;
const WURZEL_Y_PX = 70.4;
const DECKKRAFT_VOLL = 255;
const DECKKRAFT_KAUM = 1;
const RGBA_STELLEN = 4;
const ALPHA_STELLE = 3;
const BILDPUNKT_UNTEN_RECHTS = { spalte: 80, zeile: 70 };
const BILDPUNKT_NAHE_MITTE = { spalte: 53, zeile: 42 };
const BILDPUNKT_OBEN_LINKS = { spalte: 10, zeile: 10 };
const NETZ_PUNKTE = [0, 0, 50, 0, 100, 0, 0, 40, 50, 40, 100, 40, 0, 80, 50, 80, 100, 80];
const ALLE_ACHT_DREIECKE = [[0, 2, 8], [0, 8, 6], [2, 4, 10], [2, 10, 8], [6, 8, 14], [6, 14, 12], [8, 10, 16], [8, 16, 14]];
const NUR_UNTEN_RECHTS = [[8, 10, 16], [8, 16, 14]];
const NUR_OBEN_LINKS = [[0, 2, 8], [0, 8, 6]];

const GEWICHTE = [0.73618871, 0.758943617, 1, 0.238037094, 0.265610904, 0.889580965, 0.115584925, 0.146535158, 0.796904683];
const GEWICHTE_SPITZE = [0.784316361, 0.817921937, 1, 0, 0.000705955, 0.95966512, 0, 0, 0.868503273];

const ZUSTAND_SCHLAG = { beat: 0.33, flap: 0.34, bend: 0.42, compression: 0, tipLag: 0.8, rootRotation: 0, intensity: 1 };
const VERFORMUNGEN = [
  {
    name: "Ruhe lässt jeden Punkt an seinem Platz",
    zustand: { beat: 0, flap: 0, bend: 0, compression: 0, tipLag: 0, rootRotation: 0, intensity: 1 },
    punkte: NETZ_PUNKTE,
  },
  {
    name: "ein Schlag mit nachziehender Spitze",
    zustand: ZUSTAND_SCHLAG,
    punkte: [26.766412735, -3.566033602, 74.076210022, 14.934865952, 123.647476196, 42.918258667, 4.322543144, 37.168800354, 53.967819214, 44.053192139, 105.633911133, 75.379623413, -0.986980617, 77.166442871, 48.605106354, 83.266181946, 90.329696655, 108.972946167],
  },
  {
    name: "starke Stauchung endet an der kleinsten Stauchung, mit gedrehter Wurzel",
    zustand: { beat: 0, flap: -0.16, bend: 0.12, compression: 3, tipLag: 0, rootRotation: 0.5, intensity: 1 },
    punkte: [14.079249382, 30.654798508, 41.45652771, 33.263526917, 68.90776062, 35.972705841, 7.163957596, 44.335548401, 46.249973297, 49.017559052, 66.754943848, 57.806911469, 1.4353019, 76.831237793, 45.669063568, 81.242630005, 64.656906128, 79.679161072],
  },
  {
    name: "halbe Stärke dämpft alle Kanäle außer der Wurzeldrehung",
    zustand: { beat: -0.4, flap: 0.6, bend: 0.5, compression: 0.4, tipLag: -0.3, rootRotation: 1, intensity: 0.5 },
    punkte: [16.072498322, -0.269822568, 62.9858284, 10.289146423, 110.284332275, 24.775405884, 5.90790844, 36.895713806, 54.503696442, 45.664112091, 100.924713135, 59.671276093, -1.100681305, 76.083480835, 47.827129364, 84.233009338, 92.648010254, 95.794837952],
  },
];

const DREIECK_OBEN = {
  verts: [0, 2, 8],
  src: [{ px: 0, py: 0 }, { px: 50, py: 0 }, { px: 50, py: 40 }],
  center: { px: 33.333333333, py: 13.333333333 },
  coefA: [-0.02, 0.02, 0],
  coefC: [0, -0.025, 0.025],
  coefE: [1, 0, 0],
};
const DREIECK_UNTEN = {
  verts: [0, 8, 6],
  src: [{ px: 0, py: 0 }, { px: 50, py: 40 }, { px: 0, py: 40 }],
  center: { px: 16.666666667, py: 26.666666667 },
  coefA: [0, 0.02, -0.02],
  coefC: [-0.025, 0, 0.025],
  coefE: [1, 0, 0],
};

const ZEICHNUNG_VERFORMT = [
  "save:[]", "beginPath:[]",
  "lineTo:[15.822,0.719]", "lineTo:[40.779,10.351]", "lineTo:[30.053,25.773]",
  "closePath:[]", "clip:[]",
  "setTransform:[0.946,0.37,-0.503,0.728,32.766,2.434]",
  "drawImage:[\"bild\",0,0,54,44,0,0,54,44]",
  "restore:[]",
];
const ZEICHNUNG_RUHEND = [
  "save:[]", "beginPath:[]",
  "lineTo:[49.304,39.721]", "lineTo:[100.586,39.531]", "lineTo:[100.397,80.636]",
  "closePath:[]", "clip:[]",
  "setTransform:[1,0,0,1,0,0]",
  "drawImage:[\"bild\",47,37,53,43,47,37,53,43]",
  "restore:[]",
];

async function ausModul(name) {
  const modul = await import("../../src/ui/widgets/gemeinsam/fluegel-netz.ts").catch(() => ({}));
  assert.notEqual(modul[name], undefined, `${MODUL} stellt ${name} bereit, den Teil der Flügel-Animation mit den Werten der bisherigen Engine`);
  return modul[name];
}

function gleicheWerte(ist, soll, wo) {
  assert.equal(ist.length, soll.length, wo);
  soll.forEach((erwartet, stelle) => {
    const abweichung = Math.abs(ist[stelle] - erwartet);
    assert.ok(abweichung <= GENAUIGKEIT, `${wo}, Stelle ${stelle}: ${ist[stelle]} statt ${erwartet}`);
  });
}

function gleichesDreieck(ist, soll, wo) {
  assert.deepEqual(Array.from(ist.verts), soll.verts, `${wo}: Ecken`);
  gleicheWerte(ist.src.flatMap((ecke) => [ecke.px, ecke.py]), soll.src.flatMap((ecke) => [ecke.px, ecke.py]), `${wo}: Quellecken`);
  gleicheWerte([ist.center.px, ist.center.py], [soll.center.px, soll.center.py], `${wo}: Mitte`);
  for (const feld of ["coefA", "coefC", "coefE"]) gleicheWerte(Array.from(ist[feld]), soll[feld], `${wo}: ${feld}`);
}

function netz() {
  return new Float32Array(NETZ_PUNKTE);
}

function tinte(...bildpunkte) {
  const data = new Uint8ClampedArray(BILD_BREITE_PX * BILD_HOEHE_PX * RGBA_STELLEN);
  for (const { spalte, zeile, deckkraft } of bildpunkte) {
    data[(zeile * BILD_BREITE_PX + spalte) * RGBA_STELLEN + ALPHA_STELLE] = deckkraft;
  }
  return { data, cols: BILD_BREITE_PX, rows: BILD_HOEHE_PX };
}

function dokumentMitTinte(bildTinte, aufrufe = []) {
  return {
    createElement(tag) {
      aufrufe.push(`createElement:${tag}`);
      const ebene = {
        getContext(art) {
          aufrufe.push(`getContext:${art}`);
          return {
            drawImage: (bild, links, oben) => aufrufe.push(`drawImage:${bild.name}:${links}:${oben}`),
            getImageData: (...bereich) => {
              aufrufe.push(`getImageData:${bereich.join(":")}:${ebene.width}:${ebene.height}`);
              return { data: bildTinte.data };
            },
          };
        },
      };
      return ebene;
    },
  };
}

function rundung(_schluessel, wert) {
  return typeof wert === "number" ? Math.round(wert * 1000) / 1000 : wert;
}

function aufzeichnenderKontext() {
  const aufrufe = [];
  const kontext = new Proxy({}, {
    get(_ziel, name) {
      return (...argumente) => { aufrufe.push(`${String(name)}:${JSON.stringify(argumente, rundung)}`); };
    },
  });
  return { kontext, aufrufe };
}

async function verformungsKontext() {
  const buildWeights = await ausModul("buildWeights");
  const original = netz();
  const { weights, weightsTip } = buildWeights(original, WURZEL_X_PX, WURZEL_Y_PX);
  return { original, weights, weightsTip, rootX: WURZEL_X_PX, rootY: WURZEL_Y_PX };
}

test("Die Mitte des Flügels liegt bei 250,5 und 238, der Flügel füllt 92 % der Fläche, die Wurzel sitzt bei 23 % und 88 % des Bilds", async () => {
  assert.equal(await ausModul("WING_CENTER_X"), 250.5);
  assert.equal(await ausModul("WING_CENTER_Y"), 238);
  assert.equal(await ausModul("WING_FIT"), 434 / 0.92);
  assert.deepEqual({ ...(await ausModul("DEFAULT_ROOT")) }, { anteilX: 0.23, anteilY: 0.88 });
  assert.equal(await ausModul("LIFT_GAIN_PX"), 30);
});

const SMOOTHSTEP = [
  [[0, 1, -0.5], 0],
  [[0, 1, 0.25], 0.15625],
  [[0, 1, 0.5], 0.5],
  [[0.45, 1, 0.7], 0.4320060105184071],
  [[0.45, 1, 2], 1],
  [[0.2, 0.6, 0.3], 0.15624999999999997],
];

for (const [[anfang, ende, wert], erwartet] of SMOOTHSTEP) {
  test(`smoothstep von ${anfang} bis ${ende} liefert bei ${wert} den Wert der bisherigen Engine`, async () => {
    const smoothstep = await ausModul("smoothstep");
    assert.equal(smoothstep(anfang, ende, wert), erwartet);
  });
}

test("Die Gewichte wachsen mit dem Abstand zur Wurzel, die Spitze zieht erst ab 45 % des Abstands mit", async () => {
  const buildWeights = await ausModul("buildWeights");
  const { weights, weightsTip } = buildWeights(netz(), WURZEL_X_PX, WURZEL_Y_PX);
  gleicheWerte(Array.from(weights), GEWICHTE, "Gewichte");
  gleicheWerte(Array.from(weightsTip), GEWICHTE_SPITZE, "Gewichte der Spitze");
});

for (const { name, zustand, punkte } of VERFORMUNGEN) {
  test(`Verformung des Netzes: ${name}`, async () => {
    const deform = await ausModul("deform");
    const kontext = await verformungsKontext();
    const ausgabe = new Float32Array(NETZ_PUNKTE.length);
    deform(kontext, zustand, ausgabe);
    gleicheWerte(Array.from(ausgabe), punkte, name);
    assert.deepEqual(Array.from(kontext.original), NETZ_PUNKTE, "das Ausgangsnetz bleibt unverändert");
  });
}

test("Ein Dreieck aus drei Netzpunkten trägt Ecken, Mitte und die Koeffizienten der Abbildung wie bisher", async () => {
  const makeTriangle = await ausModul("makeTriangle");
  gleichesDreieck(makeTriangle(netz(), [0, 1, 4]), DREIECK_OBEN, "oberes Dreieck");
  gleichesDreieck(makeTriangle(netz(), [0, 4, 3]), DREIECK_UNTEN, "unteres Dreieck");
});

test("Drei Punkte auf einer Linie bilden kein Dreieck", async () => {
  const makeTriangle = await ausModul("makeTriangle");
  assert.equal(makeTriangle(new Float32Array([0, 0, 1, 1, 2, 2]), [0, 1, 2]), null);
});

const DREIECKSNETZE = [
  { name: "Ohne lesbare Tinte bekommt jede Zelle zwei Dreiecke", tinte: null, dreiecke: ALLE_ACHT_DREIECKE },
  { name: "Ohne Tinte im Bild entsteht kein Dreieck", tinte: tinte(), dreiecke: [] },
  { name: "Nur die Zelle mit Tinte bekommt Dreiecke", tinte: tinte({ ...BILDPUNKT_UNTEN_RECHTS, deckkraft: DECKKRAFT_VOLL }), dreiecke: NUR_UNTEN_RECHTS },
  { name: "Tinte nur oben links gibt den Zellen rechts und unten keine Dreiecke", tinte: tinte({ ...BILDPUNKT_OBEN_LINKS, deckkraft: DECKKRAFT_VOLL }), dreiecke: NUR_OBEN_LINKS },
  { name: "Tinte bis 4 px neben einer Zelle zählt für sie mit, schon bei kleinster Deckkraft", tinte: tinte({ ...BILDPUNKT_NAHE_MITTE, deckkraft: DECKKRAFT_KAUM }), dreiecke: ALLE_ACHT_DREIECKE },
];

for (const { name, tinte: bildTinte, dreiecke } of DREIECKSNETZE) {
  test(`Dreiecksnetz eines 2×2-Gitters: ${name}`, async () => {
    const buildTriangles = await ausModul("buildTriangles");
    const netzDreiecke = buildTriangles({ grid: ZWEI_MAL_ZWEI, ink: bildTinte, width: BILD_BREITE_PX, height: BILD_HOEHE_PX }, netz());
    assert.deepEqual(netzDreiecke.map((dreieck) => Array.from(dreieck.verts)), dreiecke);
  });
}

test("Tinte lesen zeichnet das Bild in eine eigene Ebene seiner Größe und liest deren Bildpunkte", async () => {
  const readInk = await ausModul("readInk");
  const bildTinte = tinte({ ...BILDPUNKT_UNTEN_RECHTS, deckkraft: DECKKRAFT_VOLL });
  const aufrufe = [];
  const gelesen = readInk({ name: "flügel", naturalWidth: BILD_BREITE_PX, naturalHeight: BILD_HOEHE_PX }, dokumentMitTinte(bildTinte, aufrufe));
  assert.deepEqual(aufrufe, ["createElement:canvas", "getContext:2d", "drawImage:flügel:0:0", "getImageData:0:0:100:80:100:80"]);
  assert.deepEqual(gelesen, { data: bildTinte.data, cols: BILD_BREITE_PX, rows: BILD_HOEHE_PX });
});

test("Ist das Bild nicht lesbar, liefert Tinte lesen nichts und wirft nicht", async () => {
  const readInk = await ausModul("readInk");
  const gesperrt = { createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData() { throw new Error("Bild aus fremder Quelle"); } }) }) };
  assert.equal(readInk({ naturalWidth: BILD_BREITE_PX, naturalHeight: BILD_HOEHE_PX }, gesperrt), null);
});

test("Das Netz eines Bilds hat Punkte im Gitter, Wurzel, Gewichte und nur Dreiecke mit Tinte", async () => {
  const buildDeformContext = await ausModul("buildDeformContext");
  const bild = { name: "flügel", naturalWidth: BILD_BREITE_PX, naturalHeight: BILD_HOEHE_PX };
  const bildTinte = tinte({ ...BILDPUNKT_UNTEN_RECHTS, deckkraft: DECKKRAFT_VOLL });
  const kontext = buildDeformContext(bild, ZWEI_MAL_ZWEI, dokumentMitTinte(bildTinte));
  assert.equal(kontext.img, bild);
  assert.equal(kontext.toWing, 5, "500 px Grundbreite geteilt durch 100 px Bildbreite");
  assert.equal(kontext.cols, 3);
  assert.equal(kontext.rows, 3);
  assert.equal(kontext.rootX, WURZEL_X_PX);
  assert.equal(kontext.rootY, WURZEL_Y_PX);
  assert.deepEqual(Array.from(kontext.original), NETZ_PUNKTE);
  assert.deepEqual(Array.from(kontext.live), NETZ_PUNKTE);
  assert.notEqual(kontext.live, kontext.original, "die bewegten Punkte sind eine eigene Kopie");
  assert.deepEqual(Array.from(kontext.scr), new Array(NETZ_PUNKTE.length).fill(0));
  gleicheWerte(Array.from(kontext.weights), GEWICHTE, "Gewichte");
  gleicheWerte(Array.from(kontext.weightsTip), GEWICHTE_SPITZE, "Gewichte der Spitze");
  assert.deepEqual(kontext.triangles.map((dreieck) => Array.from(dreieck.verts)), NUR_UNTEN_RECHTS);
});

test("Das Netz eines Bilds verformt sich wie ein Netz mit denselben Punkten", async () => {
  const buildDeformContext = await ausModul("buildDeformContext");
  const deform = await ausModul("deform");
  const bild = { naturalWidth: BILD_BREITE_PX, naturalHeight: BILD_HOEHE_PX };
  const kontext = buildDeformContext(bild, ZWEI_MAL_ZWEI, dokumentMitTinte(tinte()));
  deform(kontext, ZUSTAND_SCHLAG, kontext.live);
  gleicheWerte(Array.from(kontext.live), VERFORMUNGEN[1].punkte, "verformtes Netz");
});

test("Ein Bild ohne Breite hat den Maßstab 1 und keine Dreiecke, auch wenn das Dokument keine Ebene anlegen kann", async () => {
  const buildDeformContext = await ausModul("buildDeformContext");
  const ohneEbene = { createElement() { throw new Error("keine Ebene"); } };
  const kontext = buildDeformContext({ naturalWidth: 0, naturalHeight: 0 }, { spalten: 1, zeilen: 1 }, ohneEbene);
  assert.equal(kontext.toWing, 1);
  assert.deepEqual(kontext.triangles, []);
  assert.deepEqual(Array.from(kontext.original), [0, 0, 0, 0, 0, 0, 0, 0]);
});

test("Ein Dreieck wird über einen leicht vergrößerten Ausschnitt gezeichnet, verformt und mit doppelter Pixeldichte", async () => {
  const drawTriangle = await ausModul("drawTriangle");
  const makeTriangle = await ausModul("makeTriangle");
  const deform = await ausModul("deform");
  const verformt = new Float32Array(NETZ_PUNKTE.length);
  deform(await verformungsKontext(), ZUSTAND_SCHLAG, verformt);
  const bildschirm = verformt.map((wert) => wert * 0.5 + 3);
  const { kontext, aufrufe } = aufzeichnenderKontext();
  drawTriangle(kontext, makeTriangle(netz(), [0, 1, 4]), { scr: bildschirm, img: "bild", dpr: 2, width: BILD_BREITE_PX, height: BILD_HOEHE_PX });
  assert.deepEqual(aufrufe, ZEICHNUNG_VERFORMT, "dieselben Canvas-Aufrufe wie die bisherige Engine");
});

test("Ein unverformtes Dreieck schneidet seinen Quellrahmen 2 px über die Ecken hinaus zu, am Bildrand begrenzt", async () => {
  const drawTriangle = await ausModul("drawTriangle");
  const makeTriangle = await ausModul("makeTriangle");
  const { kontext, aufrufe } = aufzeichnenderKontext();
  drawTriangle(kontext, makeTriangle(netz(), [4, 5, 8]), { scr: netz(), img: "bild", dpr: 1, width: BILD_BREITE_PX, height: BILD_HOEHE_PX });
  assert.deepEqual(aufrufe, ZEICHNUNG_RUHEND, "dieselben Canvas-Aufrufe wie die bisherige Engine");
});

test("Liegt der Quellrahmen außerhalb des Bilds, zeichnet das Dreieck nichts", async () => {
  const drawTriangle = await ausModul("drawTriangle");
  const makeTriangle = await ausModul("makeTriangle");
  const { kontext, aufrufe } = aufzeichnenderKontext();
  drawTriangle(kontext, makeTriangle(netz(), [4, 5, 8]), { scr: netz(), img: "bild", dpr: 1, width: 40, height: 30 });
  assert.deepEqual(aufrufe, []);
});

const GITTER = [
  [48, { spalten: 8, zeilen: 12 }],
  [96, { spalten: 8, zeilen: 12 }],
  [97, { spalten: 16, zeilen: 24 }],
  [112, { spalten: 16, zeilen: 24 }],
];

for (const [groesse, gitter] of GITTER) {
  test(`Ein Flügel von ${groesse} px bekommt ein Gitter von ${gitter.spalten}×${gitter.zeilen} Zellen`, async () => {
    const defaultGrid = await ausModul("defaultGrid");
    assert.deepEqual({ ...defaultGrid(groesse) }, gitter);
  });
}

const FARBEN = [
  ["#e6be5c", "230,190,92"],
  ["#000000", "0,0,0"],
  ["ffffff", "255,255,255"],
  ["#0a0b0c", "10,11,12"],
];

for (const [hex, rgb] of FARBEN) {
  test(`Die Farbe ${hex} wird zu ${rgb}`, async () => {
    const hexToRgb = await ausModul("hexToRgb");
    assert.equal(hexToRgb(hex), rgb);
  });
}

test("Das Gold von Hermes ist 230, 190, 92", async () => {
  assert.equal(await ausModul("GOLD_RGB"), "230,190,92");
});

const GOLD_DECKKRAFT = [
  [{ flap: 0, lift: 0.1 }, 0.375],
  [{ flap: -0.2, lift: 0.1 }, 0.375],
  [{ flap: 0.3, lift: 0.1 }, 0.425],
  [{ flap: 0.7, lift: 0.1 }, 0.5249999999999999],
  [{ flap: 1.5, lift: 0.1 }, 0.725],
  [{ flap: 3, lift: 0.1 }, 1],
  [{ flap: -1, lift: -1 }, 0.35],
];

for (const [zustand, deckkraft] of GOLD_DECKKRAFT) {
  test(`Gold-Deckkraft bei Schlag ${zustand.flap} und Hub ${zustand.lift} ist ${deckkraft}`, async () => {
    const goldTintAlpha = await ausModul("goldTintAlpha");
    assert.equal(goldTintAlpha(zustand), deckkraft);
  });
}
