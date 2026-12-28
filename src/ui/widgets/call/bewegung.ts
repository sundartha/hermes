const BUESTE_VOM_ENDE_PX = 132;
const LINIE_KUERZER_PX = 183;
const EINGEZOGEN_KUERZER_PX = 116;
const EINGEZOGEN_ANTEIL = 0.38;
const FLUEGEL_VOR_LINIE_PX = 51;

const AUSHOLEN_S = 0.18;
const FLUG_S = 1.1;
const FLUG_HAENGEND_S = 1.6;
const HAENGEN_GRAD = -9;
const HAENGEN_IM_FLUG_GRAD = -7;
const HAENGEN_TEMPO = 5;

const HOCKE = { hoehePx: 3, grad: 8, flap: -0.32, bend: 0.1 };
const LUFT_ANSTIEG = 2.4;
const LUFT_HOECHSTENS = 0.6;
const LUFT_ENDET_TEMPO = 25;
const LUFT_SCHWELLE = 0.02;
const TEMPO_GRENZE_PX = 500;
const TEMPO_GLAETTUNG = 8;
const SCHLAG_TEMPO = 1.9;
const SCHLAG_TEMPO_ZUSATZ = 1.3;
const SCHLAG_VOLL_AB_PX = 260;
const SCHLAG_AUSLAUF_TEMPO = 2.2;
const SCHLAG_AUSLAUF_STAERKE = 0.5;
const NEIGUNG_JE_TEMPO = 0.03;
const NEIGUNG_GRENZE_GRAD = 7;
const HUB_PX = 3.2;
const SCHWEBE_PX = 1.2;
const SCHWEBE_S = 0.52;

const KLOPFEN_NACH_S = 0.7;
const KLOPFEN_ALLE_S = 1.7;
const KLOPFEN_S = 0.52;
const KLOPFEN = { vorPx: 7, hoehePx: 2, staerke: 0.8, trifftBei: 0.36, stoss: 115 };
const KLOPFEN_WIPPT_AB_S = 0.25;

const REDE_TEMPO = 6;
const REDE_SCHWELLE = 0.08;
const REDE_SCHLAG_TEMPO = 2.3;
const REDE_STAERKE = 0.34;

const WIPPEN_ABKLINGEN_S = 0.2;
const WIPPEN_TAKT_S = 0.064;
const WIPPEN = { grad: 8, flap: 0.34, bend: 0.12, tipLag: -0.2 };
const ATEM_S = 3.6;
const ATEM = { flap: 0.07, bend: 0.06 };
const HALB = 0.5;

const BUESTE_GENEIGT_GRAD = 7;
const BUESTE_SPRICHT_GRAD = 2.5;
const WORT_STOSS = { fest: 16, jeZeichen: 5, hoechstensZeichen: 8 };
const BUESTE_BLASS = 0.5;
const FEDER = 150;
const FEDER_DAEMPFUNG = 9;
const ABHEBEN_STOSS = 70;
const ABSCHIED_STOSS = 46;
const DECKKRAFT_TEMPO = 7;
const SCHLAF_S = 4.2;
const SCHLAF_HUB = 0.012;

const LINIE_TEMPO = 7;
const WEICH_QUADRAT = 3;
const WEICH_KUBIK = 2;
const DOPPELT = 2;
const VOLLKREIS = DOPPELT * Math.PI;

export interface Stand {
  status: string | null;
  verbunden: boolean;
  ausWarteschlange: boolean;
  gestoppt?: boolean;
  spricht?: "agent" | "counterparty" | null;
}

type Ort = "links" | "bueste";

interface Ziel {
  ort: Ort;
  fluegelPx: number;
  liniePx: number;
  haengenGrad: number;
  verbunden: boolean;
  klopft: boolean;
  spricht: Stand["spricht"];
}

interface Flug {
  vonPx: number;
  linieVonPx: number;
  alterS: number;
}

export interface Zustand {
  ort: Ort;
  flug: Flug | null;
  fluegelPx: number;
  liniePx: number;
  haengenGrad: number;
  zeitS: number;
  gelandetS: number | null;
  luft: number;
  schlag: number;
  tempoPx: number;
  klopfS: number;
  rede: number;
  verbunden: boolean;
  neigungGrad: number;
  schwungGrad: number;
  deckkraft: number;
}

interface Schlag {
  flap: number;
  bend: number;
  compression: number;
  tipLag: number;
}

interface Haltung extends Schlag {
  hoehePx: number;
  drehungGrad: number;
  buesteStreckung: number;
}

interface Schlagbild extends Schlag {
  bis: number;
  hub: number;
}

const RUHE: Schlagbild = { bis: 0, flap: 0, bend: 0, compression: 0, tipLag: 0, hub: 0 };
const SCHLAGBILDER: readonly Schlagbild[] = [
  { bis: 0.12, flap: -0.34, bend: 0.12, compression: 0, tipLag: 0, hub: -0.08 },
  { bis: 0.24, flap: 1, bend: 0.64, compression: 0.5, tipLag: 0.2, hub: 0.3 },
  { bis: 0.36, flap: 0.45, bend: 0.42, compression: 0.3, tipLag: 0.55, hub: 0.62 },
  { bis: 0.48, flap: -0.1, bend: 0.2, compression: 0.08, tipLag: -0.1, hub: 0.7 },
  { bis: 0.56, flap: 0.2, bend: 0.27, compression: 0.15, tipLag: -0.26, hub: 0.55 },
  { bis: 0.64, flap: 0.5, bend: 0.34, compression: 0.22, tipLag: 0.22, hub: 0.4 },
  { ...RUHE, bis: 1 },
];

const klemme = (wert: number, von: number, bis: number): number => Math.min(bis, Math.max(von, wert));
const mische = (von: number, nach: number, anteil: number): number => von + (nach - von) * anteil;
const weich = (anteil: number): number => anteil * anteil * (WEICH_QUADRAT - WEICH_KUBIK * anteil);
const naehere = (wert: number, ziel: number, exponent: number): number => mische(wert, ziel, 1 - Math.exp(-exponent));
const buesteGrad = (verbunden: boolean): number => (verbunden ? 0 : BUESTE_GENEIGT_GRAD);
const buesteDeckkraft = (verbunden: boolean): number => (verbunden ? 1 : BUESTE_BLASS);

function linieInRuhe({ status, ausWarteschlange }: Stand, breite: number): number {
  if (status === null || status === "queued") return 0;
  if (status !== "failed" && status !== "cancelled") return breite - LINIE_KUERZER_PX;
  return ausWarteschlange ? 0 : EINGEZOGEN_ANTEIL * (breite - EINGEZOGEN_KUERZER_PX);
}

export function ziel(stand: Stand, breite: number): Ziel {
  const { status, verbunden, gestoppt = false, spricht } = stand;
  const beiDerBueste = status === "dialing" || status === "in_progress";
  return {
    ort: beiDerBueste ? "bueste" : "links",
    fluegelPx: beiDerBueste ? breite - BUESTE_VOM_ENDE_PX : 0,
    liniePx: linieInRuhe(stand, breite),
    haengenGrad: status === "failed" || status === "cancelled" ? HAENGEN_GRAD : 0,
    verbunden,
    klopft: status === "dialing" && !gestoppt,
    spricht,
  };
}

export function sprung({ ort, fluegelPx, liniePx, haengenGrad, verbunden }: Ziel): Zustand {
  return {
    ort, flug: null, fluegelPx, liniePx, haengenGrad, zeitS: 0, gelandetS: null, luft: 0, schlag: 0, tempoPx: 0, klopfS: 0, rede: 0,
    verbunden, neigungGrad: buesteGrad(verbunden), schwungGrad: 0, deckkraft: buesteDeckkraft(verbunden),
  };
}

export function wortStoss(zustand: Zustand, zeichen: number): Zustand {
  const { fest, jeZeichen, hoechstensZeichen } = WORT_STOSS;
  return { ...zustand, schwungGrad: zustand.schwungGrad + fest + jeZeichen * Math.min(hoechstensZeichen, zeichen) };
}

function klopfAnteil(klopfS: number): number | null {
  if (klopfS < KLOPFEN_NACH_S) return null;
  const anteil = ((klopfS - KLOPFEN_NACH_S) % KLOPFEN_ALLE_S) / KLOPFEN_S;
  return anteil < 1 ? anteil : null;
}

function klopfBogen(klopfS: number): number {
  return Math.sin(Math.PI * (klopfAnteil(klopfS) ?? 0));
}

function klopfNach({ klopfS }: Zustand, darfKlopfen: boolean, dt: number): number {
  const weiter = klopfS + dt;
  const klopftNoch = klopfAnteil(klopfS) !== null && klopfAnteil(weiter) !== null;
  return darfKlopfen || klopftNoch ? weiter : 0;
}

function flugAnteil({ alterS }: Flug, haengt: boolean): number {
  return klemme((alterS - AUSHOLEN_S) / (haengt ? FLUG_HAENGEND_S : FLUG_S), 0, 1);
}

function linieImFlug({ linieVonPx }: Flug, dorthin: Ziel, { fluegelPx, anteil }: { fluegelPx: number; anteil: number }): number {
  const { ort, liniePx, haengenGrad } = dorthin;
  const amFluegelPx = Math.max(0, fluegelPx - FLUEGEL_VOR_LINIE_PX);
  if (ort === "bueste") return Math.min(liniePx, Math.max(linieVonPx, amFluegelPx));
  if (haengenGrad !== 0 && linieVonPx > liniePx) return Math.min(linieVonPx, Math.max(liniePx, amFluegelPx));
  return mische(linieVonPx, liniePx, weich(anteil));
}

type Ortswechsel = Pick<Zustand, "ort" | "flug" | "fluegelPx" | "liniePx" | "gelandetS">;

function bewegeFluegel(vorher: Zustand, dorthin: Ziel, dt: number): Ortswechsel & { anteil: number } {
  const { ort } = dorthin;
  const begonnen = ort === vorher.ort ? vorher.flug : { vonPx: vorher.fluegelPx - KLOPFEN.vorPx * klopfBogen(vorher.klopfS), linieVonPx: vorher.liniePx, alterS: 0 };
  if (!begonnen) {
    const liniePx = naehere(vorher.liniePx, dorthin.liniePx, dt * LINIE_TEMPO);
    return { ort, flug: null, fluegelPx: dorthin.fluegelPx, liniePx, gelandetS: vorher.gelandetS, anteil: 0 };
  }
  const flug = { ...begonnen, alterS: begonnen.alterS + dt };
  const anteil = flugAnteil(flug, dorthin.haengenGrad !== 0);
  const fluegelPx = mische(flug.vonPx, dorthin.fluegelPx, weich(anteil));
  const liniePx = linieImFlug(flug, dorthin, { fluegelPx, anteil });
  if (anteil < 1) return { ort, flug, fluegelPx, liniePx, gelandetS: null, anteil };
  return { ort, flug: null, fluegelPx, liniePx, gelandetS: vorher.zeitS + dt, anteil: 0 };
}

function luftNach(vorher: Zustand, { flug, anteil }: { flug: Flug | null; anteil: number }, dt: number): number {
  if (!flug) return 0;
  if (anteil === 0) return naehere(vorher.luft, 0, dt * LUFT_ENDET_TEMPO);
  return Math.min(1, LUFT_ANSTIEG * Math.sin(Math.PI * anteil)) * LUFT_HOECHSTENS;
}

function schlagNach(vorher: Zustand, { luft, tempoPx, klopfS, rede }: Pick<Zustand, "luft" | "tempoPx" | "klopfS" | "rede">, dt: number): number {
  const klopfen = klopfAnteil(klopfS);
  const schlag = klopfAnteil(vorher.klopfS) === null ? vorher.schlag : 0;
  if (klopfen !== null) return klopfen;
  if (luft > LUFT_SCHWELLE) {
    return (schlag + dt * (SCHLAG_TEMPO + Math.min(1, Math.abs(tempoPx) / SCHLAG_VOLL_AB_PX) * SCHLAG_TEMPO_ZUSATZ)) % 1;
  }
  if (rede > REDE_SCHWELLE) return (schlag + dt * REDE_SCHLAG_TEMPO) % 1;
  const weiter = schlag > 0 ? schlag + dt * SCHLAG_AUSLAUF_TEMPO : 0;
  return weiter < 1 ? weiter : 0;
}

type Bueste = Pick<Zustand, "verbunden" | "neigungGrad" | "schwungGrad" | "deckkraft">;

function buesteZielGrad({ verbunden, spricht }: Ziel): number {
  return verbunden && spricht === "counterparty" ? BUESTE_SPRICHT_GRAD : buesteGrad(verbunden);
}

function bewegeBueste(vorher: Zustand, dorthin: Ziel, { stoss, dt }: { stoss: number; dt: number }): Bueste {
  const { verbunden } = dorthin;
  const abgehoben = verbunden && !vorher.verbunden ? ABHEBEN_STOSS : 0;
  const verabschiedet = verbunden && vorher.ort === "bueste" && dorthin.ort === "links" ? ABSCHIED_STOSS : 0;
  const schwung = vorher.schwungGrad - abgehoben - stoss + verabschiedet;
  const kraft = -FEDER * (vorher.neigungGrad - buesteZielGrad(dorthin)) - FEDER_DAEMPFUNG * schwung;
  const schwungGrad = schwung + kraft * dt;
  return {
    verbunden,
    schwungGrad,
    neigungGrad: vorher.neigungGrad + schwungGrad * dt,
    deckkraft: naehere(vorher.deckkraft, buesteDeckkraft(verbunden), dt * DECKKRAFT_TEMPO),
  };
}

function klopfWirkung(vorher: Zustand, klopfS: number): { stoss: number; ausgeklopft: boolean } {
  const [davor, jetzt] = [klopfAnteil(vorher.klopfS), klopfAnteil(klopfS)];
  const trifft = jetzt !== null && jetzt > KLOPFEN.trifftBei && (davor ?? 0) <= KLOPFEN.trifftBei;
  return { stoss: trifft ? KLOPFEN.stoss : 0, ausgeklopft: davor !== null && jetzt === null };
}

export function schritt(vorher: Zustand, dorthin: Ziel, dt: number): Zustand {
  if (dt <= 0) return vorher;
  const { anteil, ...ortswechsel } = bewegeFluegel(vorher, dorthin, dt);
  const { flug } = ortswechsel;
  const zeitS = vorher.zeitS + dt;
  const klopfS = klopfNach(vorher, dorthin.klopft && !flug, dt);
  const { stoss, ausgeklopft } = klopfWirkung(vorher, klopfS);
  const fluegelPx = ortswechsel.fluegelPx + KLOPFEN.vorPx * klopfBogen(klopfS);
  const luft = luftNach(vorher, { flug, anteil }, dt);
  const gemessen = klemme((fluegelPx - vorher.fluegelPx) / dt, -TEMPO_GRENZE_PX, TEMPO_GRENZE_PX);
  const tempoPx = naehere(vorher.tempoPx, gemessen, dt * TEMPO_GLAETTUNG);
  const rede = naehere(vorher.rede, dorthin.spricht === "agent" ? 1 : 0, dt * REDE_TEMPO);
  const haengenZiel = flug && dorthin.haengenGrad !== 0 ? HAENGEN_IM_FLUG_GRAD : dorthin.haengenGrad;
  return {
    ...ortswechsel,
    ...bewegeBueste(vorher, dorthin, { stoss, dt }),
    fluegelPx,
    gelandetS: ausgeklopft && !flug ? zeitS - KLOPFEN_WIPPT_AB_S : ortswechsel.gelandetS,
    haengenGrad: naehere(vorher.haengenGrad, haengenZiel, dt * HAENGEN_TEMPO),
    zeitS,
    luft,
    tempoPx,
    klopfS,
    rede,
    schlag: schlagNach(vorher, { luft, tempoPx, klopfS, rede }, dt),
  };
}

function schlagbildBei(schlag: number): Schlagbild {
  const nummer = SCHLAGBILDER.findIndex(({ bis }) => schlag <= bis);
  const [von, nach] = [SCHLAGBILDER[nummer - 1] ?? RUHE, SCHLAGBILDER[nummer] ?? RUHE];
  const anteil = weich(klemme((schlag - von.bis) / (nach.bis - von.bis || 1), 0, 1));
  const zwischen = (feld: keyof Schlagbild): number => mische(von[feld], nach[feld], anteil);
  return {
    bis: schlag, flap: zwischen("flap"), bend: zwischen("bend"), compression: zwischen("compression"),
    tipLag: zwischen("tipLag"), hub: zwischen("hub"),
  };
}

function wippen({ zeitS, gelandetS }: Zustand): number {
  if (gelandetS === null) return 0;
  const seitS = zeitS - gelandetS;
  return Math.exp(-seitS / WIPPEN_ABKLINGEN_S) * Math.cos(seitS / WIPPEN_TAKT_S);
}

function schlagStaerke({ luft, klopfS, rede }: Zustand): number {
  const klopft = klopfAnteil(klopfS) === null ? 0 : KLOPFEN.staerke;
  const laeuftAus = klopft === 0 && luft <= LUFT_SCHWELLE && rede <= REDE_SCHWELLE ? SCHLAG_AUSLAUF_STAERKE : 0;
  return Math.max(klopft, luft, REDE_STAERKE * rede, laeuftAus);
}

export function haltung(zustand: Zustand): Haltung {
  const { flug, ort, luft, schlag, zeitS, tempoPx, klopfS, haengenGrad, verbunden } = zustand;
  const bild = schlagbildBei(schlag);
  const staerke = schlagStaerke(zustand);
  const hocke = flug && flug.alterS < AUSHOLEN_S ? Math.sin((flug.alterS / AUSHOLEN_S) * (Math.PI * HALB)) : 0;
  const wipp = wippen(zustand);
  const atem = schlag === 0 ? HALB - HALB * Math.cos((zeitS * VOLLKREIS) / ATEM_S) : 0;
  const ausholen = ort === "bueste" ? -HOCKE.grad : HOCKE.grad;
  const inFahrt = luft * klemme(tempoPx * NEIGUNG_JE_TEMPO, -NEIGUNG_GRENZE_GRAD, NEIGUNG_GRENZE_GRAD);
  return {
    flap: bild.flap * staerke + ATEM.flap * atem + WIPPEN.flap * wipp + HOCKE.flap * hocke,
    bend: bild.bend * staerke + ATEM.bend * atem + WIPPEN.bend * wipp + HOCKE.bend * hocke,
    compression: bild.compression * staerke,
    tipLag: bild.tipLag * staerke + WIPPEN.tipLag * wipp,
    hoehePx: HOCKE.hoehePx * hocke - KLOPFEN.hoehePx * klopfBogen(klopfS) - bild.hub * staerke * HUB_PX + luft * Math.sin(zeitS / SCHWEBE_S) * SCHWEBE_PX,
    drehungGrad: ausholen * hocke + inFahrt + WIPPEN.grad * wipp + haengenGrad,
    buesteStreckung: verbunden ? 1 : 1 + SCHLAF_HUB * Math.sin((zeitS * VOLLKREIS) / SCHLAF_S),
  };
}
