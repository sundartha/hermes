import { UI_READY_EVENT, UI_READY_FLAG } from "../gemeinsam/bruecke-host.ts";
import { alsObjekt, eintrag, feld } from "../gemeinsam/ist-objekt.ts";
import { beobachte } from "../gemeinsam/fluegel-animation.ts";
import { gruppen } from "../gemeinsam/rufnummer.ts";
import { stelleWecker } from "../gemeinsam/zeitquelle.ts";
import { Abfrage, type Ziel } from "./abfrage.ts";
import { Anzeige } from "./anzeige.ts";
import { verbunden, zeigeBueste } from "./buesten.ts";
import { failureReasonKey, isAwaitPlaceholder, nenntErgebnisOderGrund, resultLine, type Texte } from "./ergebnis.ts";
import type { ErgebnisSaetze, KartenFenster, Uebersetzen } from "./fenster.ts";
import { isTerminalStatus } from "./konstanten.ts";
import { ansichtFuer, updateHudPhase, zeigeKopf } from "./kopf.ts";
import { Laufzeit } from "./laufzeit.ts";
import { Szene } from "./szene.ts";
import { alsText } from "./textfeld.ts";
import { applyNextSteps, renderTranscriptLines } from "./verlauf.ts";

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
  private readonly saetze: ErgebnisSaetze;
  private aktuell = "dialing";
  private bestaetigt = false;
  private gezeigt: string | null = null;
  private name = "";
  private nummer: string | null = null;
  private gespraechGefuehrt = false;
  private ergebnisFertig = false;
  private ergebniszeileGefuellt = false;

  constructor(fenster: KartenFenster) {
    this.fenster = fenster;
    this.anzeige = new Anzeige(fenster.document, uebersetzerVon(fenster));
    this.abfrage = new Abfrage(fenster, this.anzeige, this);
    this.laufzeit = new Laufzeit(fenster, this.anzeige);
    this.szene = new Szene(fenster, this.anzeige);
    this.saetze = fenster.HermesI18n?.ERGEBNIS_SAETZE ?? {};
  }

  init(): void {
    const knopf = this.anzeige.element("[data-cancel]");
    if (knopf) knopf.addEventListener("click", () => {
      this.abfrage.brichAb();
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
    return this.aktuell;
  }

  ergebnisSteht(): boolean {
    return this.ergebnisFertig;
  }

  aktualisierungGestoppt(): void {
    if (this.ergebnisFertig) return;
    this.ergebniszeileGefuellt = isTerminalStatus(this.aktuell);
    this.anzeige.feldVon(this.anzeige.slot("result_summary")).schreibe("No longer updating");
    this.anzeige.setRowVisible("summary", true);
  }

  anrufGemeldet(daten: unknown): void {
    const objekt = alsObjekt(daten);
    if (!objekt) return;
    this.zeigeAuftrag(objekt);
    this.zeigeKennung(objekt);
    if (!this.bestaetigt) this.zeigeVerlauf(objekt);
  }

  anrufStatus(daten: unknown): void {
    const objekt = alsObjekt(daten);
    if (!objekt) return;
    this.zeigeAuftrag(objekt);
    this.zeigeKennung(objekt);
    this.zeigeVerlauf(objekt);
    const status = alsText(feld(objekt, "status"));
    if (!ansichtFuer(status)) return;
    this.bestaetigt = true;
    this.szene.setzeStand(status, verbunden(status, feld(objekt, "answered_at")));
  }

  anrufErgebnis(daten: unknown): void {
    const objekt = alsObjekt(daten);
    if (!objekt) return;
    const wartet = isAwaitPlaceholder(objekt);
    if (wartet && this.ergebnisFertig) return;
    this.zeigeAuftrag(objekt);
    this.zeigeKennung(objekt);
    this.ergebnisFertig = !wartet && isTerminalStatus(this.aktuell);
    this.zeigeErreicht(wartet ? null : feld(objekt, "reached"));
    this.zeigeZusammenfassung(objekt, wartet);
    if (wartet) this.abfrage.planeNachfrage();
    else this.abfrage.beendeNachfrage();
    applyNextSteps(this.anzeige, objekt);
  }

  private zeigeVerlauf(objekt: object): void {
    this.laufzeit.apply(objekt, this.abfrage.umlaufMs);
    const zeilen = feld(objekt, "last_transcript_lines");
    if (Array.isArray(zeilen)) renderTranscriptLines(this.anzeige, zeilen);
    if ("failure_reason" in objekt) this.zeigeFehlergrund(objekt);
    const status = feld(objekt, "status");
    if (!status) return;
    this.anzeige.setSlotText("status", status);
    this.zeigeStatus(alsText(status));
  }

  private texte(): Texte {
    return { uebersetze: this.anzeige.uebersetze, saetze: this.saetze };
  }

  private zeigeKennung(daten: object): void {
    const callId = feld(daten, "call_id");
    if (callId) this.anzeige.setSlotText("call_id", callId);
  }

  private zeigeAuftrag(daten: object): void {
    const roh = feld(daten, "objective");
    const auftrag = typeof roh === "string" ? roh.trim() : "";
    if (auftrag.length > 0) {
      this.anzeige.setDisplayText("[data-assignment-display]", auftrag);
      this.anzeige.setRowVisible("assignment", true);
    }
    const nummer = feld(daten, "to");
    if (typeof nummer === "string" && nummer.length > 0) {
      this.nummer = nummer;
      this.anzeige.setDisplayText("[data-number-display]", gruppen(nummer).join(" "));
    }
    zeigeBueste(this.anzeige, this.nummer);
    const empfaenger = feld(daten, "recipient_name");
    const name = typeof empfaenger === "string" ? empfaenger.trim() : "";
    if (name.length > 0) this.name = name;
    if (this.name) this.zeigeUeberschrift();
  }

  private zeigeUeberschrift(): void {
    if (!this.gezeigt) return;
    const beendet = this.gezeigt === "failed" && this.gespraechGefuehrt;
    updateHudPhase(this.anzeige, beendet ? "completed" : this.gezeigt, this.name);
  }

  private zeigeErreicht(reached: unknown): void {
    const text = eintrag(this.saetze, reached);
    if (text) this.anzeige.feldVon(this.anzeige.element("[data-reached-display]")).schreibe(text);
    this.anzeige.setRowVisible("reached", text !== undefined);
    this.gespraechGefuehrt = reached === "person" || reached === "mailbox";
    this.zeigeUeberschrift();
  }

  private zeigeFehlergrund(daten: object): void {
    const abgebrochen = feld(daten, "status") === "cancelled" ? "Cancelled" : null;
    const schluessel = failureReasonKey(feld(daten, "failure_reason")) ?? abgebrochen;
    this.anzeige.feldVon(this.anzeige.element("[data-failure-display]")).schreibe(schluessel);
  }

  private zeigeZusammenfassung(daten: object, wartet: boolean): void {
    const zeile = this.anzeige.feldVon(this.anzeige.slot("result_summary"));
    if (wartet) zeile.schreibe("Result being evaluated");
    else if ("result_summary" in daten) zeile.schreibe(null, resultLine(daten, this.texte()));
    this.ergebniszeileGefuellt = wartet || nenntErgebnisOderGrund(daten, this.saetze);
    this.zeigeErgebniszeile();
  }

  private zeigeErgebniszeile(): void {
    const sichtbar = isTerminalStatus(this.aktuell) && this.ergebniszeileGefuellt;
    this.anzeige.setRowVisible("summary", sichtbar);
  }

  private zeigeStatus(status: string): void {
    const endzustand = isTerminalStatus(status);
    this.aktuell = status;
    if (status !== this.gezeigt) {
      this.gezeigt = status;
      zeigeKopf(this.anzeige, this.fenster, { status, name: this.name });
    }
    this.anzeige.setRowVisible("lines", !endzustand);
    this.anzeige.setRowVisible("failure", status === "failed" || status === "cancelled");
    this.zeigeErgebniszeile();
    this.anzeige.setCancelDisabled(endzustand);
    if (endzustand) {
      this.abfrage.stoppe();
      this.abfrage.holeErgebnisEinmal();
    } else this.abfrage.passeTaktAn();
  }

  private beobachteSicht(): void {
    const reihe = this.anzeige.element(".verbindung");
    if (!reihe || typeof IntersectionObserver !== "function") return;
    let imBild = true;
    let reiterOffen = this.fenster.document.visibilityState !== "hidden";
    beobachte(reihe, ({ onScreen = imBild, pageVisible = reiterOffen }) => {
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
