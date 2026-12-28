import { UI_READY_EVENT, UI_READY_FLAG } from "../gemeinsam/bruecke-host.ts";
import { alsObjekt, feld } from "../gemeinsam/ist-objekt.ts";
import { beobachte } from "../gemeinsam/fluegel-animation.ts";
import { gruppen } from "../gemeinsam/rufnummer.ts";
import { stelleWecker } from "../gemeinsam/zeitquelle.ts";
import { Abfrage, type Ziel } from "./abfrage.ts";
import { Anzeige } from "./anzeige.ts";
import { verbunden, zeigeBueste } from "./buesten.ts";
import { ansichtFuer, type Lage } from "./ansichten.ts";
import { isAwaitPlaceholder, type Texte } from "./ergebnis.ts";
import { Fach, fachInhalt, SCHRITTE_KNOPF, type Stand } from "./fach.ts";
import type { KartenFenster, Uebersetzen } from "./fenster.ts";
import { isTerminalStatus } from "./konstanten.ts";
import { zeigeKopf, zeigeUeberschrift } from "./kopf.ts";
import { Laufzeit } from "./laufzeit.ts";
import { Satzfolge } from "./satz.ts";
import { Szene } from "./szene.ts";
import { alsText } from "./textfeld.ts";
import { alsBeitraege } from "./verlauf.ts";

function uebersetzerVon(fenster: KartenFenster): Uebersetzen {
  const uebersetze = fenster.HermesI18n?.uebersetze;
  return typeof uebersetze === "function" ? uebersetze : (schluessel) => schluessel;
}

export class Karte implements Ziel {
  private readonly fenster: KartenFenster;
  private readonly anzeige: Anzeige;
  private readonly abfrage: Abfrage;
  private readonly laufzeit: Laufzeit;
  private readonly szene: Szene;
  private readonly fach: Fach;
  private readonly folge: Satzfolge;
  private readonly texte: Texte;
  private stand: Stand = {
    status: "dialing", name: "", auftrag: "", beitrag: null, satz: null, grund: null, ergebnis: null, wirdAusgewertet: false, gestoppt: false,
    schritteOffen: false,
  };
  private bestaetigt = false;
  private gezeigt: string | null = null;
  private nummer: string | null = null;
  private ergebnisFertig = false;

  constructor(fenster: KartenFenster) {
    this.fenster = fenster;
    this.anzeige = new Anzeige(fenster.document, uebersetzerVon(fenster));
    this.abfrage = new Abfrage(fenster, this.anzeige, this);
    this.laufzeit = new Laufzeit(fenster, this.anzeige);
    this.fach = new Fach(this.anzeige);
    this.texte = { uebersetze: this.anzeige.uebersetze, saetze: fenster.HermesI18n?.ERGEBNIS_SAETZE ?? {} };
    this.szene = new Szene(fenster, this.anzeige, () => {
      if (this.szene.ohneUebergang()) this.folge.zumNeuesten();
      this.zeigeFach();
    });
    this.folge = new Satzfolge({
      zeigeSatz: (beitrag, satz) => {
        this.merke({ beitrag, satz });
        this.zeigeFach();
      },
      zeigeWoerter: (anzahl) => {
        this.fach.zeigeWoerter(anzahl);
      },
      wortGesagt: (sprecher, zeichen) => {
        this.szene.wortGesagt(sprecher, zeichen);
      },
      esSpricht: (sprecher) => {
        this.szene.setzeSprecher(sprecher);
      },
    });
  }

  init(): void {
    const knopf = this.anzeige.element("[data-cancel]");
    if (knopf) knopf.addEventListener("click", () => {
      this.abfrage.brichAb();
    });
    this.anzeige.element(SCHRITTE_KNOPF)?.addEventListener("click", () => {
      this.merke({ schritteOffen: !this.stand.schritteOffen });
      this.zeigeFach();
    });
    this.zeigeStatus("dialing");
    this.nachErstemBild(() => {
      this.szene.haengeEin();
    });
    this.beobachteSicht();
    this.fenster.addEventListener("message", (ereignis) => {
      this.abfrage.empfange(ereignis?.data);
    });
    this.sobaldBereit(() => {
      this.abfrage.starte();
    });
  }

  haltStill(still: boolean): void {
    this.anzeige.element(".w")?.toggleAttribute?.("data-still", still);
    this.szene.haltStill(still);
  }

  status(): string {
    return this.stand.status;
  }

  ergebnisSteht(): boolean {
    return this.ergebnisFertig;
  }

  aktualisierungGestoppt(): void {
    if (this.ergebnisFertig) return;
    this.merke({ gestoppt: true });
    this.folge.beende();
    this.szene.klopfeNichtMehr();
    this.zeigeFach();
  }

  anrufGemeldet(daten: object): void {
    this.zeigeAuftrag(daten);
    this.zeigeKennung(daten);
    if (!this.bestaetigt) {
      this.zeigeVerlauf(daten);
      this.zeigeGespraech(daten);
    }
    this.zeigeFach();
  }

  anrufStatus(daten: unknown): void {
    const objekt = alsObjekt(daten);
    if (!objekt) return;
    this.zeigeAuftrag(objekt);
    this.zeigeKennung(objekt);
    this.zeigeVerlauf(objekt);
    const status = alsText(feld(objekt, "status"));
    if (ansichtFuer(status)) {
      this.bestaetigt = true;
      this.szene.setzeStand(status, verbunden(status, feld(objekt, "answered_at")));
    }
    this.zeigeGespraech(objekt);
    this.zeigeFach();
  }

  anrufErgebnis(daten: unknown): void {
    const objekt = alsObjekt(daten);
    if (!objekt) return;
    const wartet = isAwaitPlaceholder(objekt);
    if (wartet && this.ergebnisFertig) return;
    this.zeigeAuftrag(objekt);
    this.zeigeKennung(objekt);
    this.ergebnisFertig = !wartet && isTerminalStatus(this.stand.status);
    this.merke({ ergebnis: wartet ? null : { ...this.stand.ergebnis, ...objekt }, wirdAusgewertet: wartet, gestoppt: false });
    zeigeUeberschrift(this.anzeige, this.lage());
    if (wartet) this.abfrage.planeNachfrage();
    else this.abfrage.beendeNachfrage();
    this.zeigeFach();
  }

  private zeigeVerlauf(objekt: object): void {
    this.laufzeit.apply(objekt, this.abfrage.umlaufMs);
    const status = feld(objekt, "status");
    this.merke({ grund: feld(objekt, "failure_reason") });
    if (!status) return;
    this.anzeige.setSlotText("status", status);
    this.zeigeStatus(alsText(status));
  }

  private zeigeGespraech(daten: object): void {
    const beendet = isTerminalStatus(this.stand.status);
    if (beendet) this.folge.beende();
    const zeilen = feld(daten, "last_transcript_lines");
    if (!Array.isArray(zeilen)) return;
    const beitraege = alsBeitraege(zeilen);
    if (beendet && beitraege.length === 0) return;
    if (this.bestaetigt) this.folge.hoere(beitraege, beendet || this.stand.gestoppt || this.szene.ohneUebergang());
    else this.merke({ beitrag: beitraege.at(-1) ?? null, satz: null });
  }

  private merke(neu: Partial<Stand>): void {
    this.stand = { ...this.stand, ...neu };
  }

  private lage(): Lage {
    const { status, name, ergebnis } = this.stand;
    return { status, name, erreicht: feld(ergebnis, "reached") };
  }

  private zeigeFach(): void {
    if (isTerminalStatus(this.stand.status) && this.szene.unterwegs()) return;
    this.fach.zeige(fachInhalt(this.stand, this.texte), this.szene.ohneUebergang());
  }

  private zeigeKennung(daten: object): void {
    const callId = feld(daten, "call_id");
    if (callId) this.anzeige.setSlotText("call_id", callId);
  }

  private zeigeAuftrag(daten: object): void {
    const roh = feld(daten, "objective");
    const auftrag = typeof roh === "string" ? roh.trim() : "";
    if (auftrag.length > 0) this.merke({ auftrag });
    const nummer = feld(daten, "to");
    if (typeof nummer === "string" && nummer.length > 0) {
      this.nummer = nummer;
      this.anzeige.setDisplayText("[data-number-display]", gruppen(nummer).join(" "));
    }
    zeigeBueste(this.anzeige, this.nummer);
    const empfaenger = feld(daten, "recipient_name");
    const name = typeof empfaenger === "string" ? empfaenger.trim() : "";
    if (name.length > 0) this.merke({ name });
    zeigeUeberschrift(this.anzeige, this.lage());
  }

  private zeigeStatus(status: string): void {
    const endzustand = isTerminalStatus(status);
    this.merke({ status });
    if (status !== this.gezeigt) {
      this.gezeigt = status;
      zeigeKopf(this.anzeige, this.fenster, this.lage());
    }
    this.anzeige.setCancelDisabled(endzustand);
    if (endzustand) {
      this.abfrage.stoppe();
      this.abfrage.holeErgebnisEinmal();
    } else this.abfrage.passeTaktAn();
  }

  private beobachteSicht(): void {
    const karte = this.anzeige.element(".w");
    if (!karte || typeof IntersectionObserver !== "function") return;
    let imBild = true;
    let reiterOffen = this.fenster.document.visibilityState !== "hidden";
    beobachte(karte, ({ onScreen = imBild, pageVisible = reiterOffen }) => {
      imBild = onScreen;
      reiterOffen = pageVisible;
      this.setzeSichtbar(imBild && reiterOffen);
    });
    this.setzeSichtbar(reiterOffen);
  }

  private setzeSichtbar(sichtbar: boolean): void {
    this.szene.setzeSichtbar(sichtbar);
    this.laufzeit.setzeSichtbar(sichtbar);
  }

  private sobaldBereit(start: () => void): void {
    if (this.fenster[UI_READY_FLAG]) {
      start();
      return;
    }
    this.fenster.addEventListener(UI_READY_EVENT, start, { once: true });
  }

  private nachErstemBild(tu: () => void): void {
    if (typeof this.fenster.requestAnimationFrame !== "function") {
      tu();
      return;
    }
    this.fenster.requestAnimationFrame(() => {
      if (typeof this.fenster.requestIdleCallback === "function") this.fenster.requestIdleCallback(tu);
      else stelleWecker(tu, 0);
    });
  }
}
