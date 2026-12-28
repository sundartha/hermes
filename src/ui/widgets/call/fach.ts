import { eintrag, feld } from "../gemeinsam/ist-objekt.ts";
import { anzahlSchritte, ohneSchritte, zeigeNaechsteSchritte } from "../gemeinsam/naechste-schritte.ts";
import { loescheWecker, stelleWecker } from "../gemeinsam/zeitquelle.ts";
import { gespraechGefuehrt, nenntPerson } from "./ansichten.ts";
import type { Anzeige } from "./anzeige.ts";
import { failureReasonKey, resultLine, type Texte } from "./ergebnis.ts";
import type { Knoten } from "./fenster.ts";
import { isTerminalStatus } from "./konstanten.ts";
import { woerterVon } from "./satz.ts";
import type { Beitrag } from "./verlauf.ts";

const FACH = "[data-fach]";
export const SCHRITTE_KNOPF = "[data-steps-toggle]";
const ROLLT = ".inhalt";
const WECHSEL = "data-wechsel";
const AUSBLENDEN_MS = 160;
const ABSTAND_UNTEN_PX = 12;
const GERUNDET_PX = 1;

export interface Stand {
  status: string;
  name: string;
  auftrag: string;
  beitrag: Beitrag | null;
  satz: number | null;
  grund: unknown;
  ergebnis: object | null;
  wirdAusgewertet: boolean;
  gestoppt: boolean;
  schritteOffen: boolean;
}

interface Zeile {
  art: "wer" | "text" | "zitat";
  schluessel?: string;
  text?: string;
  satz?: number | null;
}

interface FussRechts {
  anzahl: number;
  keine: boolean;
}

export interface Inhalt {
  zeilen: Zeile[];
  offeneSchritte: object | null;
  fussRechts: FussRechts;
}

const FUSS_LEER: FussRechts = { anzahl: 0, keine: false };

function zeilenMitText(art: Zeile["art"], text: unknown): Zeile[] {
  return typeof text === "string" && text.trim() ? [{ art, text }] : [];
}

function ueberschriftNenntGrund({ status, grund, ergebnis }: Stand): boolean {
  return status === "failed" && failureReasonKey(grund) === "No answer" && !gespraechGefuehrt(feld(ergebnis, "reached"));
}

function grundZeilen(stand: Stand): Zeile[] {
  const { status, grund } = stand;
  if ((status !== "failed" && status !== "cancelled") || ueberschriftNenntGrund(stand)) return [];
  const schluessel = failureReasonKey(grund) ?? (status === "cancelled" ? "Cancelled" : null);
  return schluessel ? [{ art: "wer", schluessel: "Reason" }, { art: "text", schluessel }] : [];
}

function ergebnisZeilen(stand: Stand, ergebnis: object, texte: Texte): Zeile[] {
  const { status, name } = stand;
  const erreicht = feld(ergebnis, "reached");
  const wer = nenntPerson({ status, name, erreicht }) || ueberschriftNenntGrund(stand) ? undefined : eintrag(texte.saetze, erreicht);
  return [
    ...(wer ? [{ art: "wer" as const, schluessel: wer }] : []),
    ...zeilenMitText("text", resultLine(ergebnis, texte)),
    ...zeilenMitText("zitat", feld(feld(ergebnis, "counterparty_answer"), "text")),
  ];
}

function gespraechsZeilen({ name, auftrag, beitrag, satz }: Stand): Zeile[] {
  if (!beitrag) return auftrag ? [{ art: "wer", schluessel: "Assignment" }, { art: "text", text: auftrag }] : [];
  const sprecher = beitrag.role === "agent" ? "Hermes" : name;
  return [sprecher ? { art: "wer", text: sprecher } : { art: "wer", schluessel: "Other party" }, { art: "text", text: beitrag.text, satz }];
}

export function fachInhalt(stand: Stand, texte: Texte): Inhalt {
  const { ergebnis } = stand;
  const ohneErgebnis = { offeneSchritte: null, fussRechts: FUSS_LEER };
  const grund = grundZeilen(stand);
  if (stand.gestoppt) return { zeilen: [...grund, { art: "text", schluessel: "No longer updating" }], ...ohneErgebnis };
  if (!isTerminalStatus(stand.status)) return { zeilen: gespraechsZeilen(stand), ...ohneErgebnis };
  if (stand.wirdAusgewertet) return { zeilen: [...grund, { art: "text", schluessel: "Result being evaluated" }], ...ohneErgebnis };
  const zeilen = ergebnis ? [...grund, ...ergebnisZeilen(stand, ergebnis, texte)] : grund;
  const anzahl = anzahlSchritte(ergebnis);
  return {
    zeilen: zeilen.length > 0 ? zeilen : gespraechsZeilen(stand),
    offeneSchritte: stand.schritteOffen && anzahl > 0 ? ergebnis : null,
    fussRechts: { anzahl, keine: ohneSchritte(ergebnis) },
  };
}

export class Fach {
  private readonly anzeige: Anzeige;
  private inhalt: Inhalt = { zeilen: [], offeneSchritte: null, fussRechts: FUSS_LEER };
  private kennung = "";
  private woerter: Knoten[] = [];
  private gesprochen = 0;
  private gerolltPx = 0;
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
    if (neu) this.fuelleFuss();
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

  zeigeWoerter(anzahl: number): void {
    this.gesprochen = anzahl;
    if (this.wecker !== null) return;
    const gesagt = this.woerter.slice(0, anzahl);
    this.rolleZu(gesagt.at(-1));
    for (const wort of gesagt) wort.className = "wort gesagt";
  }

  private rolleZu(wort: Knoten | undefined): void {
    const rollt = this.anzeige.element(ROLLT);
    if (!wort || !rollt) return;
    const standPx = rollt.scrollTop ?? 0;
    const hoehePx = rollt.clientHeight ?? 0;
    this.gerolltPx = Math.min(this.gerolltPx, (rollt.scrollHeight ?? 0) - hoehePx);
    if (standPx < this.gerolltPx - GERUNDET_PX) return;
    const unten = (wort.offsetTop ?? 0) + (wort.offsetHeight ?? 0) + ABSTAND_UNTEN_PX - hoehePx;
    if (unten <= standPx) return;
    rollt.scrollTop = unten;
    this.gerolltPx = rollt.scrollTop;
  }

  private setzeSofort(neu: boolean): void {
    const offen = this.wecker !== null;
    if (this.wecker !== null) loescheWecker(this.wecker);
    this.wecker = null;
    if (neu || offen) this.fuelle();
    this.anzeige.element(ROLLT)?.removeAttribute?.(WECHSEL);
  }

  private uebergang(richtung: "aus" | "ein"): void {
    this.anzeige.element(ROLLT)?.setAttribute?.(WECHSEL, richtung);
  }

  private fuelle(): void {
    const { anzeige, inhalt } = this;
    const fach = anzeige.element(FACH);
    if (!fach) return;
    while (fach.firstChild) fach.removeChild(fach.firstChild);
    this.woerter = [];
    for (const zeile of inhalt.zeilen) fach.appendChild(this.baue(zeile));
    anzeige.setVisible(FACH, inhalt.offeneSchritte === null);
    this.fuelleSchritte();
    const rollt = anzeige.element(ROLLT);
    if (rollt) rollt.scrollTop = 0;
    this.gerolltPx = 0;
    this.zeigeWoerter(this.gesprochen);
  }

  private baue({ art, schluessel, text, satz }: Zeile): Knoten {
    const { doc } = this.anzeige;
    const zeile = doc.createElement("div");
    zeile.className = art;
    if (typeof satz !== "number") {
      this.anzeige.feldVon(zeile).schreibe(schluessel, text);
      return zeile;
    }
    this.woerter = woerterVon(text ?? "").map((wort) => {
      const knoten = doc.createElement("span");
      knoten.className = "wort";
      knoten.textContent = `${wort} `;
      zeile.appendChild(knoten);
      return knoten;
    });
    return zeile;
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
    anzeige.setVisible('[data-row="next_steps"]', zeigeNaechsteSchritte(seite, liste, inhalt.offeneSchritte));
  }

  private fuelleFuss(): void {
    const { anzeige } = this;
    const { offeneSchritte, fussRechts: { anzahl, keine } } = this.inhalt;
    const knopf = anzeige.element(SCHRITTE_KNOPF);
    const aufschrift = anzeige.uebersetze(anzahl === 1 ? "{n} next step" : "{n} next steps").replace("{n}", String(anzahl));
    anzeige.feldVon(knopf).schreibe(null, aufschrift);
    knopf?.setAttribute?.("aria-expanded", String(offeneSchritte !== null));
    anzeige.setVisible(SCHRITTE_KNOPF, anzahl > 0);
    anzeige.feldVon(anzeige.element("[data-no-steps]")).schreibe(keine ? "No next steps" : null, "");
    anzeige.setVisible("[data-start-display]", anzahl === 0 && !keine);
  }
}
