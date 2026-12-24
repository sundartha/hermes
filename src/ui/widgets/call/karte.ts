import { UI_READY_EVENT, UI_READY_FLAG } from "../gemeinsam/bruecke-host.ts";
import { alsObjekt, feld } from "../gemeinsam/ist-objekt.ts";
import { gruppen } from "../gemeinsam/rufnummer.ts";
import { stelleWecker } from "../gemeinsam/zeitquelle.ts";
import { Abfrage, type Ziel } from "./abfrage.ts";
import { Anzeige } from "./anzeige.ts";
import { failureReasonKey, isAwaitPlaceholder, resultLine, stateLabelKey, type Texte } from "./ergebnis.ts";
import type { ErgebnisSaetze, KartenFenster, Uebersetzen } from "./fenster.ts";
import { Fluegel } from "./fluegel.ts";
import { isTerminalStatus } from "./konstanten.ts";
import { updateHudPhase, wingStatusFor, zeigeKopf } from "./kopf.ts";
import { Laufzeit } from "./laufzeit.ts";
import { alsText } from "./textfeld.ts";
import { applyNextSteps, applyTranscript, pageLanguage, renderTranscriptLines } from "./verlauf.ts";

function uebersetzerVon(fenster: KartenFenster): Uebersetzen {
  const uebersetze = fenster.HermesI18n?.uebersetze;
  return typeof uebersetze === "function" ? uebersetze : (schluessel) => schluessel;
}

export class Karte implements Ziel {
  private readonly fenster: KartenFenster;
  private readonly anzeige: Anzeige;
  private readonly abfrage: Abfrage;
  private readonly laufzeit: Laufzeit;
  private readonly fluegel = new Fluegel();
  private readonly saetze: ErgebnisSaetze;
  private aktuell = "dialing";
  private gezeigt: string | null = null;
  private name = "";
  private ergebnisOffen = false;
  private ergebnisFertig = false;

  constructor(fenster: KartenFenster) {
    this.fenster = fenster;
    this.anzeige = new Anzeige(fenster.document, uebersetzerVon(fenster));
    this.abfrage = new Abfrage(fenster, this.anzeige, this);
    this.laufzeit = new Laufzeit(fenster, this.anzeige);
    this.saetze = fenster.HermesI18n?.ERGEBNIS_SAETZE ?? { grund: {} };
  }

  init(): void {
    const knopf = this.anzeige.element("[data-cancel]");
    if (knopf) knopf.addEventListener("click", () => {
      this.abfrage.brichAb();
    });
    const anstoss = this.anzeige.element("[data-wing-nudge]");
    if (anstoss) anstoss.addEventListener("animationiteration", () => {
      this.fluegel.anstossen();
    });
    this.zeigeStatus("dialing");
    this.nachErstemBild(() => {
      this.fluegel.einhaengen(this.anzeige, wingStatusFor(this.aktuell));
    });
    this.fenster.addEventListener("message", (ereignis) => {
      this.abfrage.empfange(ereignis?.data);
    });
    this.sobaldBereit(() => {
      this.abfrage.starte();
    });
  }

  status(): string {
    return this.aktuell;
  }

  ergebnisNachladbar(): boolean {
    return this.ergebnisOffen || (this.aktuell === "completed" && !this.ergebnisFertig);
  }

  aktualisierungGestoppt(): void {
    const ergebnisFehlt = this.aktuell === "completed" && (this.ergebnisOffen || !this.ergebnisFertig);
    if (isTerminalStatus(this.aktuell) && !ergebnisFehlt) return;
    this.anzeige.feldVon(this.anzeige.slot("result_summary")).schreibe("No longer updating");
    this.anzeige.setRowVisible("summary", true);
  }

  transkript(meta: unknown): void {
    applyTranscript(this.anzeige, meta);
  }

  anrufStatus(daten: unknown): void {
    const objekt = alsObjekt(daten);
    if (!objekt) return;
    this.zeigeAuftrag(objekt);
    this.zeigeKennung(objekt);
    this.laufzeit.apply(objekt, this.abfrage.umlaufMs);
    const zeilen = feld(objekt, "last_transcript_lines");
    if (Array.isArray(zeilen)) renderTranscriptLines(this.anzeige, zeilen);
    if ("failure_reason" in objekt) this.zeigeFehlergrund(objekt);
    const status = feld(objekt, "status");
    if (!status) return;
    this.anzeige.setSlotText("status", status);
    this.zeigeStatus(alsText(status));
  }

  anrufErgebnis(daten: unknown): void {
    const objekt = alsObjekt(daten);
    if (!objekt) return;
    this.zeigeAuftrag(objekt);
    this.zeigeKennung(objekt);
    const wartet = isAwaitPlaceholder(objekt, this.aktuell);
    this.ergebnisOffen = wartet;
    this.ergebnisFertig = !wartet;
    this.zeigeZusammenfassung(objekt, wartet);
    this.zeigeZustand(objekt, wartet);
    if (wartet) this.abfrage.ladeErgebnisNach();
    this.anzeige.applyResultRow("next_step", feld(objekt, "next_step"));
    applyNextSteps(this.anzeige, objekt);
  }

  private texte(): Texte {
    return { uebersetze: this.anzeige.uebersetze, saetze: this.saetze, sprache: pageLanguage(this.anzeige.doc) };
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
    if (typeof nummer === "string" && nummer.length > 0) this.anzeige.setDisplayText("[data-number-display]", gruppen(nummer).join(" "));
    const empfaenger = feld(daten, "recipient_name");
    const name = typeof empfaenger === "string" ? empfaenger.trim() : "";
    if (name.length > 0) this.name = name;
    if (this.name && this.gezeigt) updateHudPhase(this.anzeige, this.gezeigt, this.name);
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
    this.anzeige.setRowVisible("summary", this.aktuell === "completed");
  }

  private zeigeZustand(daten: object, wartet: boolean): void {
    if (!("result_state" in daten)) return;
    const schluessel = stateLabelKey(daten, this.aktuell);
    const sichtbar = Boolean(schluessel) && !(wartet && daten.result_state === "unconfirmed");
    this.anzeige.setRowVisible("state", sichtbar);
    if (!sichtbar) return;
    const knoten = this.anzeige.element("[data-state-display]");
    if (typeof knoten?.setAttribute === "function") knoten.setAttribute("data-state", alsText(daten.result_state));
    this.anzeige.feldVon(knoten).schreibe(schluessel);
  }

  private zeigeStatus(status: string): void {
    const endzustand = isTerminalStatus(status);
    this.aktuell = status;
    this.fluegel.setStatus(wingStatusFor(status));
    if (status !== this.gezeigt) {
      this.gezeigt = status;
      zeigeKopf(this.anzeige, this.fenster, { status, name: this.name });
    }
    this.anzeige.setRowVisible("lines", !endzustand);
    this.anzeige.setRowVisible("failure", status === "failed" || status === "cancelled");
    this.anzeige.setRowVisible("summary", status === "completed");
    this.anzeige.setCancelDisabled(endzustand);
    if (endzustand) this.abfrage.stoppe();
    else this.abfrage.passeTaktAn();
    if (status === "completed" || status === "failed") this.abfrage.holeErgebnisEinmal();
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
