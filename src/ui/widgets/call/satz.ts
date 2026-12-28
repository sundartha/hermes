import { jetztMs, loescheWecker, MS_PER_SECOND, stelleWecker } from "../gemeinsam/zeitquelle.ts";
import type { Beitrag } from "./verlauf.ts";

const ERSTES_WORT_S = 0.32;
const JE_WORT_S = 0.07;
const JE_ZEICHEN_S = 0.038;
const SATZZEICHEN_S = 0.24;
const SATZZEICHEN = /[,.?!]$/;
const PAUSE_S = 0.95;

interface Wort {
  wort: string;
  abS: number;
  bisS: number;
}

export function woerterVon(satz: string): string[] {
  return satz.split(/\s+/).filter(Boolean);
}

export function sprechtakt(satz: string): Wort[] {
  let abS = ERSTES_WORT_S;
  return woerterVon(satz).map((wort) => {
    const bisS = abS + JE_WORT_S + JE_ZEICHEN_S * wort.length + (SATZZEICHEN.test(wort) ? SATZZEICHEN_S : 0);
    const gesprochen = { wort, abS, bisS };
    abS = bisS;
    return gesprochen;
  });
}

function schliesstAn(gesehen: readonly Beitrag[], zeilen: readonly Beitrag[], anzahl: number): boolean {
  return gesehen.slice(-anzahl).every(({ role, text }, stelle) => zeilen[stelle]?.role === role && zeilen[stelle].text === text);
}

export function neueZeilen(gesehen: readonly Beitrag[] | null, zeilen: readonly Beitrag[]): Beitrag[] {
  if (gesehen?.length === 0) return [...zeilen];
  for (let anzahl = Math.min(gesehen?.length ?? 0, zeilen.length); gesehen && anzahl > 0; anzahl -= 1) {
    if (schliesstAn(gesehen, zeilen, anzahl)) return zeilen.slice(anzahl);
  }
  return zeilen.slice(-1);
}

export interface Vortrag {
  zeigeSatz(beitrag: Beitrag | null, nummer: number | null): void;
  zeigeWoerter(anzahl: number): void;
  wortGesagt(sprecher: Beitrag["role"], zeichen: number): void;
  esSpricht(sprecher: Beitrag["role"] | null): void;
}

interface Laufend {
  beitrag: Beitrag;
  takt: Wort[];
  beginnMs: number;
  gesprochen: number;
}

export class Satzfolge {
  private readonly vortrag: Vortrag;
  private gesehen: readonly Beitrag[] | null = null;
  private wartend: Beitrag[] = [];
  private laufend: Laufend | null = null;
  private nummer = 0;
  private wecker: ReturnType<typeof stelleWecker> | null = null;

  constructor(vortrag: Vortrag) {
    this.vortrag = vortrag;
  }

  hoere(zeilen: readonly Beitrag[], sofort: boolean): void {
    const neu = neueZeilen(this.gesehen, zeilen);
    const ganz = sofort || this.gesehen === null;
    this.gesehen = zeilen;
    const neuester = neu.at(-1);
    if (zeilen.length === 0) this.zeigeGanz(null);
    if (!neuester) return;
    if (ganz) this.zeigeGanz(neuester);
    else if (this.beschaeftigt()) this.beginne(neuester, []);
    else {
      this.wartend = neu;
      if (this.wecker === null) this.naechster();
    }
  }

  zumNeuesten(): void {
    if (this.beschaeftigt()) this.zeigeGanz(this.wartend.at(-1) ?? this.laufend?.beitrag ?? null);
  }

  beende(): void {
    this.halteAn();
    if (!this.laufend) return;
    this.laufend.gesprochen = this.laufend.takt.length;
    this.vortrag.zeigeWoerter(this.laufend.gesprochen);
  }

  private beschaeftigt(): boolean {
    return this.wartend.length > 0 || (this.laufend !== null && this.laufend.gesprochen < this.laufend.takt.length);
  }

  private halteAn(): void {
    if (this.wecker !== null) loescheWecker(this.wecker);
    this.wecker = null;
    this.wartend = [];
    this.vortrag.esSpricht(null);
  }

  private zeigeGanz(beitrag: Beitrag | null): void {
    this.halteAn();
    this.laufend = null;
    this.vortrag.zeigeSatz(beitrag, null);
  }

  private naechster(): void {
    const [beitrag, ...danach] = this.wartend;
    if (beitrag) this.beginne(beitrag, danach);
  }

  private beginne(beitrag: Beitrag, danach: Beitrag[]): void {
    this.halteAn();
    this.wartend = danach;
    this.nummer += 1;
    this.laufend = { beitrag, takt: sprechtakt(beitrag.text), beginnMs: jetztMs(), gesprochen: 0 };
    this.vortrag.zeigeWoerter(0);
    this.vortrag.zeigeSatz(beitrag, this.nummer);
    this.vortrag.esSpricht(beitrag.role);
    this.sprichWeiter();
  }

  private sprichWeiter(): void {
    if (!this.laufend) return;
    const { beitrag, takt, beginnMs, gesprochen } = this.laufend;
    const wort = takt[gesprochen];
    if (wort) {
      this.wecke(beginnMs + wort.abS * MS_PER_SECOND, () => {
        this.laufend = { beitrag, takt, beginnMs, gesprochen: gesprochen + 1 };
        this.vortrag.zeigeWoerter(gesprochen + 1);
        this.vortrag.wortGesagt(beitrag.role, wort.wort.length);
        this.sprichWeiter();
      });
      return;
    }
    this.vortrag.esSpricht(null);
    this.wecke(beginnMs + ((takt.at(-1)?.bisS ?? 0) + PAUSE_S) * MS_PER_SECOND, () => {
      this.naechster();
    });
  }

  private wecke(umMs: number, tu: () => void): void {
    this.wecker = stelleWecker(() => {
      this.wecker = null;
      tu();
    }, umMs - jetztMs());
  }
}
