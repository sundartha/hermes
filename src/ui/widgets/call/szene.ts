import { baueBuehne, type Buehne, FRAME_BUDGET_TOLERANCE, type Kontext, ladeBild, zeichne } from "../gemeinsam/fluegel-animation.ts";
import { buildDeformContext, defaultGrid, deform } from "../gemeinsam/fluegel-netz.ts";
import { jetztMs, MS_PER_SECOND } from "../gemeinsam/zeitquelle.ts";
import type { Anzeige } from "./anzeige.ts";
import { haltung, schritt, sprung, type Stand, wortStoss, ziel, type Zustand } from "./bewegung.ts";
import { BUESTE } from "./buesten.ts";
import type { KartenFenster, Knoten } from "./fenster.ts";
import type { Beitrag } from "./verlauf.ts";

const REIHE = ".verbindung";
const REIHE_BREIT_PX = 392;
const FLUEGEL_PX = 72;
const RAND_PX = 22.5;
const RAENDER = 2;
const WURZEL = { anteilX: 0.26, anteilY: 0.86 };
const LAENGSTER_SCHRITT_S = 0.05;
const BILDER_JE_SEKUNDE = 60;
const BILD_FRUEHESTENS_MS = (FRAME_BUDGET_TOLERANCE * MS_PER_SECOND) / BILDER_JE_SEKUNDE;

declare const ResizeObserver: new (melde: () => void) => { observe(ziel: object): void };

class Flugbild {
  private readonly buehne: Buehne;
  private readonly netz: Kontext;

  constructor(wirt: Knoten, bild: Knoten) {
    this.netz = buildDeformContext<Kontext["img"]>(bild, { ...defaultGrid(FLUEGEL_PX), wurzel: WURZEL }, wirt.ownerDocument);
    this.buehne = baueBuehne(wirt, FLUEGEL_PX + RAENDER * RAND_PX);
    const wurzel = [WURZEL.anteilX, WURZEL.anteilY].map((anteil) => `${String(RAND_PX + anteil * FLUEGEL_PX)}px`);
    Object.assign(this.buehne.canvas.style, { transformOrigin: wurzel.join(" ") });
  }

  zeige(zustand: Zustand): void {
    const { buehne, netz } = this;
    const { flap, bend, compression, tipLag, hoehePx, drehungGrad } = haltung(zustand);
    deform(netz, { beat: 0, lift: 0, rootRotation: 0, intensity: 1, flap, bend, compression, tipLag }, netz.live);
    const massstab = FLUEGEL_PX / netz.img.naturalWidth;
    netz.live.forEach((wert, stelle) => {
      netz.scr[stelle] = RAND_PX + wert * massstab;
    });
    zeichne(buehne, netz, null);
    const ort = `translate(${String(zustand.fluegelPx - RAND_PX)}px,${String(hoehePx - RAND_PX)}px)`;
    Object.assign(buehne.canvas.style, { transform: `${ort} rotate(${String(drehungGrad)}deg)` });
  }
}

export class Szene {
  private readonly fenster: KartenFenster;
  private readonly anzeige: Anzeige;
  private readonly beiRuhe: () => void;
  private readonly ruhig: boolean;
  private stand: Stand = { status: null, verbunden: false, ausWarteschlange: false };
  private zustand: Zustand;
  private flugbild: Flugbild | null = null;
  private bereit = false;
  private still = false;
  private sichtbar = true;
  private springt = false;
  private bildId: number | null = null;
  private zuletztMs = 0;

  constructor(fenster: KartenFenster, anzeige: Anzeige, beiRuhe: () => void) {
    this.beiRuhe = beiRuhe;
    this.fenster = fenster;
    this.anzeige = anzeige;
    const wenigerBewegung = fenster.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    this.ruhig = wenigerBewegung || typeof fenster.requestAnimationFrame !== "function";
    this.zustand = sprung(this.ziel());
  }

  haengeEin(): void {
    this.bereit = true;
    this.beobachteBreite();
    this.ladeFlugbild();
    this.uebernimm();
  }

  setzeStand(status: string, verbunden: boolean): void {
    const spaetGeoeffnet = this.stand.status === null && status !== "queued" && status !== "dialing";
    const gewaehlt = status === "dialing" || status === "in_progress";
    this.stand = { ...this.stand, status, verbunden, ausWarteschlange: status === "queued" || (this.stand.ausWarteschlange && !gewaehlt) };
    this.springt ||= spaetGeoeffnet || (!this.still && !this.sichtbar);
    this.uebernimm();
  }

  setzeSprecher(spricht: Beitrag["role"] | null): void {
    this.stand = { ...this.stand, spricht };
  }

  klopfeNichtMehr(): void {
    this.stand = { ...this.stand, gestoppt: true };
  }

  wortGesagt(sprecher: Beitrag["role"], zeichen: number): void {
    if (sprecher === "counterparty" && this.bildId !== null) this.zustand = wortStoss(this.zustand, zeichen);
  }

  setzeSichtbar(sichtbar: boolean): void {
    this.sichtbar = sichtbar;
    this.uebernimm();
    this.beiRuhe();
  }

  haltStill(still: boolean): void {
    this.still = still;
    this.uebernimm();
    this.beiRuhe();
  }

  ohneUebergang(): boolean {
    return this.ruhig || this.still || !this.sichtbar;
  }

  unterwegs(): boolean {
    if (this.ohneUebergang()) return false;
    return this.zustand.flug !== null || this.zustand.ort !== this.ziel().ort;
  }

  private ziel(): ReturnType<typeof ziel> {
    const breite = this.anzeige.element(REIHE)?.clientWidth ?? 0;
    return ziel(this.stand, breite > 0 ? breite : REIHE_BREIT_PX);
  }

  private uebernimm(): void {
    if (!this.bereit || (this.still && !this.ruhig)) {
      this.halteBilderAn();
      return;
    }
    const sofort = this.ruhig || !this.sichtbar;
    if (sofort || this.springt) {
      this.springt = false;
      this.zustand = sprung(this.ziel());
      this.zeige();
    }
    if (sofort) this.halteBilderAn();
    else this.starteBilder();
  }

  private zeige(): void {
    const { neigungGrad, deckkraft, liniePx } = this.zustand;
    const { buesteStreckung } = haltung(this.zustand);
    const bueste = this.anzeige.element(BUESTE)?.style;
    if (bueste) Object.assign(bueste, { transform: `rotate(${String(neigungGrad)}deg) scaleY(${String(buesteStreckung)})`, opacity: String(deckkraft) });
    const linie = this.anzeige.element(".track")?.style;
    if (linie) linie.width = `${String(liniePx)}px`;
    this.flugbild?.zeige(this.zustand);
  }

  private starteBilder(): void {
    if (this.bildId !== null) return;
    this.zuletztMs = jetztMs();
    this.bildId = this.fenster.requestAnimationFrame(this.bild);
  }

  private halteBilderAn(): void {
    if (this.bildId !== null) this.fenster.cancelAnimationFrame(this.bildId);
    this.bildId = null;
  }

  private readonly bild = (): void => {
    this.bildId = this.fenster.requestAnimationFrame(this.bild);
    const jetzt = jetztMs();
    if (jetzt - this.zuletztMs < BILD_FRUEHESTENS_MS) return;
    const dt = Math.min((jetzt - this.zuletztMs) / MS_PER_SECOND, LAENGSTER_SCHRITT_S);
    this.zuletztMs = jetzt;
    const flog = this.zustand.flug !== null;
    this.zustand = schritt(this.zustand, this.ziel(), dt);
    this.zeige();
    if (flog && this.zustand.flug === null) this.beiRuhe();
  };

  private beobachteBreite(): void {
    const reihe = this.anzeige.element(REIHE);
    if (!reihe || typeof ResizeObserver !== "function") return;
    new ResizeObserver(() => {
      this.uebernimm();
    }).observe(reihe);
  }

  private ladeFlugbild(): void {
    const wirt = this.anzeige.element("[data-wing-canvas]");
    const bild = this.anzeige.element("[data-wing] img");
    if (!wirt || !bild) return;
    ladeBild({ image: bild }, () => {
      try {
        this.flugbild = new Flugbild(wirt, bild);
        this.flugbild.zeige(this.zustand);
        const ruhend = this.anzeige.element("[data-wing]")?.style;
        if (ruhend) ruhend.display = "none";
      } catch {
        this.flugbild = null;
      }
    });
  }
}
