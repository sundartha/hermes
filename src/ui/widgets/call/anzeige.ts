import type { Dokument, Knoten, Uebersetzen } from "./fenster.ts";
import { Textfeld, dashIfEmpty } from "./textfeld.ts";

export function groupNumber(roh: string): string {
  const treffer = /^\+49(30|40|69|89|1[567]\d)(\d{4,})$/.exec(roh);
  if (!treffer) return roh;
  const [, vorwahl = "", rest = ""] = treffer;
  return `+49 ${vorwahl} ${rest}`;
}

export class Anzeige {
  readonly doc: Dokument;
  readonly uebersetze: Uebersetzen;

  constructor(doc: Dokument, uebersetze: Uebersetzen) {
    this.doc = doc;
    this.uebersetze = uebersetze;
  }

  element(selektor: string): Knoten | null {
    return this.doc.querySelector(selektor);
  }

  slot(name: string): Knoten | null {
    return this.element('[data-mcp="' + name + '"]');
  }

  feldVon(knoten: Knoten | null): Textfeld {
    return new Textfeld(knoten, this.uebersetze);
  }

  setSlotText(name: string, wert: unknown): void {
    const knoten = this.slot(name);
    if (knoten) knoten.textContent = dashIfEmpty(wert);
  }

  setDisplayText(selektor: string, wert: unknown): void {
    const knoten = this.element(selektor);
    if (knoten) knoten.textContent = dashIfEmpty(wert);
  }

  setRowVisible(zeile: string, sichtbar: boolean): void {
    const knoten = this.element('[data-row="' + zeile + '"]');
    if (knoten?.style) knoten.style.display = sichtbar ? "" : "none";
  }

  applyResultRow(zeile: string, wert: unknown): void {
    const vorhanden = typeof wert === "string" && wert.length > 0;
    this.setRowVisible(zeile, vorhanden);
    if (vorhanden) this.setSlotText(zeile, wert);
  }

  setCancelDisabled(gesperrt: boolean): void {
    const knopf = this.element("[data-cancel]");
    if (!knopf) return;
    knopf.disabled = gesperrt;
    if (knopf.style) knopf.style.display = gesperrt ? "none" : "";
  }
}
