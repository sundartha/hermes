import { eintrag, feld } from "../gemeinsam/ist-objekt.ts";
import { zeigeNaechsteSchritte } from "../gemeinsam/naechste-schritte.ts";
import { loescheWecker, stelleWecker } from "../gemeinsam/zeitquelle.ts";
import { nenntPerson } from "./ansichten.ts";
import type { Anzeige } from "./anzeige.ts";
import { failureReasonKey, resultLine, type Texte } from "./ergebnis.ts";
import type { Knoten } from "./fenster.ts";
import { isTerminalStatus } from "./konstanten.ts";
import type { Beitrag } from "./verlauf.ts";

const FACH = "[data-fach]";
const ROLLT = ".inhalt";
const WECHSEL = "data-wechsel";
const AUSBLENDEN_MS = 160;

export interface Stand {
  status: string;
  name: string;
  auftrag: string;
  beitrag: Beitrag | null;
  grund: unknown;
  ergebnis: object | null;
  wirdAusgewertet: boolean;
  gestoppt: boolean;
}

interface Zeile {
  art: "wer" | "text" | "zitat";
  schluessel?: string;
  text?: string;
}

export interface Inhalt {
  zeilen: Zeile[];
  schritte: object | null;
}

function zeilenMitText(art: Zeile["art"], text: unknown): Zeile[] {
  return typeof text === "string" && text.trim() ? [{ art, text }] : [];
}

function grundZeilen({ status, grund }: Stand): Zeile[] {
  if (status !== "failed" && status !== "cancelled") return [];
  const schluessel = failureReasonKey(grund) ?? (status === "cancelled" ? "Cancelled" : null);
  return schluessel ? [{ art: "wer", schluessel: "Reason" }, { art: "text", schluessel }] : [];
}

function ergebnisZeilen({ status, name }: Stand, ergebnis: object, texte: Texte): Zeile[] {
  const erreicht = feld(ergebnis, "reached");
  const wer = nenntPerson({ status, name, erreicht }) ? undefined : eintrag(texte.saetze, erreicht);
  return [
    ...(wer ? [{ art: "wer" as const, schluessel: wer }] : []),
    ...zeilenMitText("text", resultLine(ergebnis, texte)),
    ...zeilenMitText("zitat", feld(feld(ergebnis, "counterparty_answer"), "text")),
  ];
}

function gespraechsZeilen({ name, auftrag, beitrag }: Stand): Zeile[] {
  if (!beitrag) return auftrag ? [{ art: "wer", schluessel: "Assignment" }, { art: "text", text: auftrag }] : [];
  const sprecher = beitrag.role === "agent" ? "Hermes" : name;
  return [sprecher ? { art: "wer", text: sprecher } : { art: "wer", schluessel: "Other party" }, { art: "text", text: beitrag.text }];
}

export function fachInhalt(stand: Stand, texte: Texte): Inhalt {
  const { ergebnis } = stand;
  const grund = grundZeilen(stand);
  if (stand.gestoppt) return { zeilen: [...grund, { art: "text", schluessel: "No longer updating" }], schritte: null };
  if (isTerminalStatus(stand.status)) {
    if (stand.wirdAusgewertet) return { zeilen: [...grund, { art: "text", schluessel: "Result being evaluated" }], schritte: null };
    if (ergebnis) return { zeilen: [...grund, ...ergebnisZeilen(stand, ergebnis, texte)], schritte: ergebnis };
    if (grund.length > 0) return { zeilen: grund, schritte: null };
  }
  return { zeilen: gespraechsZeilen(stand), schritte: null };
}

export class Fach {
  private readonly anzeige: Anzeige;
  private inhalt: Inhalt = { zeilen: [], schritte: null };
  private kennung = "";
  private wecker: ReturnType<typeof stelleWecker> | null = null;

  constructor(anzeige: Anzeige) {
    this.anzeige = anzeige;
  }

  zeige(inhalt: Inhalt, sofort: boolean): void {
    const kennung = JSON.stringify([inhalt, this.anzeige.sprache()]);
    const neu = kennung !== this.kennung;
    const warLeer = this.inhalt.zeilen.length === 0;
    this.kennung = kennung;
    this.inhalt = inhalt;
    if (sofort || (neu && warLeer)) this.setzeSofort(neu);
    else if (neu && this.wecker === null) {
      this.uebergang("aus");
      this.wecker = stelleWecker(() => {
        this.wecker = null;
        this.fuelle();
        this.uebergang("ein");
      }, AUSBLENDEN_MS);
    }
  }

  private setzeSofort(neu: boolean): void {
    const offen = this.wecker !== null;
    if (this.wecker !== null) loescheWecker(this.wecker);
    this.wecker = null;
    if (neu || offen) this.fuelle();
    this.anzeige.element(FACH)?.removeAttribute?.(WECHSEL);
  }

  private uebergang(richtung: "aus" | "ein"): void {
    this.anzeige.element(FACH)?.setAttribute?.(WECHSEL, richtung);
  }

  private fuelle(): void {
    const { anzeige, inhalt } = this;
    const fach = anzeige.element(FACH);
    if (!fach) return;
    while (fach.firstChild) fach.removeChild(fach.firstChild);
    for (const { art, schluessel, text } of inhalt.zeilen) {
      const zeile = anzeige.doc.createElement("div");
      zeile.className = art;
      anzeige.feldVon(zeile).schreibe(schluessel, text);
      fach.appendChild(zeile);
    }
    this.fuelleSchritte();
    const rollt = anzeige.element(ROLLT);
    if (rollt) rollt.scrollTop = 0;
  }

  private fuelleSchritte(): void {
    const { anzeige, inhalt } = this;
    const liste = anzeige.element("[data-next-steps]");
    if (!liste) return;
    const seite = {
      doc: anzeige.doc,
      beschrifte: (knoten: Knoten, schluessel: string) => {
        anzeige.feldVon(knoten).schreibe(schluessel);
      },
    };
    anzeige.setRowVisible("next_steps", zeigeNaechsteSchritte(seite, liste, inhalt.schritte));
  }
}
