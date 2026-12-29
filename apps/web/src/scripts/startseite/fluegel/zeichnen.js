import daten from "../../../lib/startseite/fluegel.json";
import { glatt, strecke } from "../../geschichte/rechnen.js";

const MASS = daten.zeichnung;
const BEIDE_SEITEN = 2;
const ACHSEN = 2;
const VERDOPPELT = 2;
const WERTE_JE_KNOTEN = 4;
const HALB = 0.5;
const ZIFFERN = 2;
const UNIFORMEN = ["bild", "wurzel", "saum", "rand", "stellung", "versatz", "weich", "schaerfe", "deckkraft"];

const KNOTEN_SHADER = `#version 300 es
in vec2 ort;
in vec2 gewicht;
uniform vec2 bild, wurzel, versatz;
uniform vec4 stellung;
uniform float saum, rand;
out vec2 stelle;
void main() {
  float drehung = (stellung.x + stellung.y * gewicht.x) * gewicht.x + stellung.w * gewicht.y;
  float laenge = max(${MASS.stauchungMin.toFixed(ZIFFERN)}, 1.0 - stellung.z * gewicht.x);
  vec2 arm = (ort - wurzel) * laenge;
  vec2 punkt = wurzel + mat2(cos(drehung), sin(drehung), -sin(drehung), cos(drehung)) * arm + rand + versatz;
  stelle = (ort + saum) / (bild + 2.0 * saum);
  gl_Position = vec4((punkt / (bild + 2.0 * rand) * 2.0 - 1.0) * vec2(1.0, -1.0), 0.0, 1.0);
}`;

const FARB_SHADER = `#version 300 es
precision highp float;
in vec2 stelle;
uniform sampler2D fluegel;
uniform vec2 weich;
uniform float schaerfe, deckkraft;
out vec4 farbe;
void main() {
  if (deckkraft == 0.0) {
    farbe = texture(fluegel, stelle);
    return;
  }
  float summe = textureLod(fluegel, stelle, schaerfe).a;
  if (schaerfe > 0.0) {
    for (int ecke = 0; ecke < 4; ecke += 1) summe += textureLod(fluegel, stelle + (vec2(ecke % 2, ecke / 2) * 2.0 - 1.0) * weich, schaerfe).a;
    summe /= 5.0;
  }
  farbe = vec4(0.0, 0.0, 0.0, summe * deckkraft);
}`;

function neueFlaeche(breite, hoehe, rand) {
  const flaeche = document.createElement("canvas");
  flaeche.width = breite + BEIDE_SEITEN * rand;
  flaeche.height = hoehe + BEIDE_SEITEN * rand;
  return flaeche;
}

function mitSaum(bild) {
  const flaeche = neueFlaeche(bild.naturalWidth, bild.naturalHeight, MASS.saum);
  flaeche.getContext("2d").drawImage(bild, MASS.saum, MASS.saum);
  return flaeche;
}

function neueKnoten(breite, hoehe) {
  const wurzel = [MASS.wurzel[0] * breite, MASS.wurzel[1] * hoehe];
  const reichweite = Math.hypot(Math.max(wurzel[0], breite - wurzel[0]), Math.max(wurzel[1], hoehe - wurzel[1])) * MASS.reichweite;
  const auf = (nummer, anzahl, laenge) => (nummer / anzahl) * (laenge + BEIDE_SEITEN * MASS.saum) - MASS.saum;
  const knoten = [];
  for (let zeile = 0; zeile <= MASS.zeilen; zeile += 1) {
    for (let spalte = 0; spalte <= MASS.spalten; spalte += 1) {
      const [links, oben] = [auf(spalte, MASS.spalten, breite), auf(zeile, MASS.zeilen, hoehe)];
      const abstand = Math.min(1, Math.hypot(links - wurzel[0], oben - wurzel[1]) / reichweite);
      knoten.push(links, oben, abstand ** MASS.steife, glatt(strecke(abstand, MASS.spitzeAb, 1)));
    }
  }
  return { wurzel, knoten: new Float32Array(knoten) };
}

function neueEcken() {
  const jeZeile = MASS.spalten + 1;
  const ecken = [];
  for (let zeile = 0; zeile < MASS.zeilen; zeile += 1) {
    for (let spalte = 0; spalte < MASS.spalten; spalte += 1) {
      const oben = zeile * jeZeile + spalte;
      const unten = oben + jeZeile;
      ecken.push(oben, oben + 1, unten + 1, oben, unten + 1, unten);
    }
  }
  return new Uint16Array(ecken);
}

function neuesProgramm(stift) {
  const programm = stift.createProgram();
  for (const [art, quelle] of [[stift.VERTEX_SHADER, KNOTEN_SHADER], [stift.FRAGMENT_SHADER, FARB_SHADER]]) {
    const shader = stift.createShader(art);
    stift.shaderSource(shader, quelle);
    stift.compileShader(shader);
    stift.attachShader(programm, shader);
  }
  stift.linkProgram(programm);
  stift.useProgram(programm);
  return programm;
}

function ladeNetz(stift, programm, { knoten, ecken }) {
  stift.bindBuffer(stift.ARRAY_BUFFER, stift.createBuffer());
  stift.bufferData(stift.ARRAY_BUFFER, knoten, stift.STATIC_DRAW);
  stift.bindBuffer(stift.ELEMENT_ARRAY_BUFFER, stift.createBuffer());
  stift.bufferData(stift.ELEMENT_ARRAY_BUFFER, ecken, stift.STATIC_DRAW);
  const schritt = Float32Array.BYTES_PER_ELEMENT;
  ["ort", "gewicht"].forEach((name, nummer) => {
    const platz = stift.getAttribLocation(programm, name);
    stift.enableVertexAttribArray(platz);
    stift.vertexAttribPointer(platz, ACHSEN, stift.FLOAT, false, WERTE_JE_KNOTEN * schritt, nummer * ACHSEN * schritt);
  });
}

function ladeBild(stift, quelle) {
  stift.bindTexture(stift.TEXTURE_2D, stift.createTexture());
  stift.pixelStorei(stift.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  stift.texImage2D(stift.TEXTURE_2D, 0, stift.RGBA, stift.RGBA, stift.UNSIGNED_BYTE, quelle);
  stift.generateMipmap(stift.TEXTURE_2D);
  stift.texParameteri(stift.TEXTURE_2D, stift.TEXTURE_MIN_FILTER, stift.LINEAR_MIPMAP_LINEAR);
  stift.texParameteri(stift.TEXTURE_2D, stift.TEXTURE_WRAP_S, stift.CLAMP_TO_EDGE);
  stift.texParameteri(stift.TEXTURE_2D, stift.TEXTURE_WRAP_T, stift.CLAMP_TO_EDGE);
}

const faehrtDieSeite = () => document.documentElement.hasAttribute("data-faehrt");
const stufeFuer = (massstab) => Math.min(1, VERDOPPELT ** Math.ceil(Math.log2(massstab * devicePixelRatio)));

export function neueZeichnung(bild) {
  const { naturalWidth: breite, naturalHeight: hoehe } = bild;
  const { rand, saum, winkel } = MASS;
  const flaeche = neueFlaeche(breite, hoehe, rand);
  const stift = flaeche.getContext("webgl2", { antialias: false, depth: false, preserveDrawingBuffer: true });
  if (!stift) return null;
  const mass = [flaeche.width, flaeche.height];
  Object.assign(flaeche.style, { width: `${mass[0]}px`, height: `${mass[1]}px` });
  const quelle = mitSaum(bild);
  const { wurzel, knoten } = neueKnoten(breite, hoehe);
  const ecken = neueEcken();
  let ort = null;

  const richteEin = () => {
    const programm = neuesProgramm(stift);
    ort = Object.fromEntries(UNIFORMEN.map((name) => [name, stift.getUniformLocation(programm, name)]));
    ladeNetz(stift, programm, { knoten, ecken });
    ladeBild(stift, quelle);
    stift.uniform2f(ort.bild, breite, hoehe);
    stift.uniform2f(ort.wurzel, ...wurzel);
    stift.uniform1f(ort.saum, saum);
    stift.uniform1f(ort.rand, rand);
    stift.enable(stift.BLEND);
    stift.blendFunc(stift.ONE, stift.ONE_MINUS_SRC_ALPHA);
  };
  const stelleSchaerfeEin = (massstab) => {
    const [breit, hoch] = mass.map((laenge) => Math.ceil(laenge * stufeFuer(massstab)));
    if (flaeche.width === breit || (breit < flaeche.width && faehrtDieSeite())) return;
    Object.assign(flaeche, { width: breit, height: hoch });
    stift.viewport(0, 0, breit, hoch);
  };
  const male = ([quer, tief], deckkraft) => {
    stift.uniform2f(ort.versatz, quer, tief);
    stift.uniform1f(ort.deckkraft, deckkraft);
    stift.drawElements(stift.TRIANGLES, ecken.length, stift.UNSIGNED_SHORT, 0);
  };
  const zeichne = ({ schlag, biegung, stauchung, spitzen }, { quer, tief, unschaerfe, deckkraft }, massstab) => {
    stelleSchaerfeEin(massstab);
    const weite = unschaerfe * HALB;
    stift.clear(stift.COLOR_BUFFER_BIT);
    stift.uniform4f(ort.stellung, schlag * winkel.schlag, biegung * winkel.biegung, stauchung * MASS.stauchung, spitzen * winkel.spitzen);
    stift.uniform2f(ort.weich, weite / quelle.width, weite / quelle.height);
    stift.uniform1f(ort.schaerfe, Math.log2(Math.max(1, weite)));
    male([quer, tief], deckkraft);
    male([0, 0], 0);
  };

  flaeche.addEventListener("webglcontextlost", (ereignis) => ereignis.preventDefault());
  flaeche.addEventListener("webglcontextrestored", richteEin);
  richteEin();
  return { breite, flaeche, fuss: [rand + MASS.fuss[0] * breite, rand + MASS.fuss[1] * hoehe], zeichne };
}
