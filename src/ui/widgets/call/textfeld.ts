import type { Knoten, Uebersetzen } from "./fenster.ts";
import { EMDASH, I18N_ATTR } from "./konstanten.ts";

export function alsText(wert: unknown): string {
  return String(wert);
}

export function dashIfEmpty(wert: unknown): string {
  return wert === null || wert === undefined ? EMDASH : alsText(wert);
}

export class Textfeld {
  private readonly knoten: Knoten | null;
  private readonly uebersetze: Uebersetzen;

  constructor(knoten: Knoten | null, uebersetze: Uebersetzen) {
    this.knoten = knoten;
    this.uebersetze = uebersetze;
  }

  schreibe(schluessel: string | null | undefined, klartext?: unknown): void {
    if (!this.knoten) return;
    if (schluessel && typeof this.knoten.setAttribute === "function") this.knoten.setAttribute(I18N_ATTR, schluessel);
    else if (typeof this.knoten.removeAttribute === "function") this.knoten.removeAttribute(I18N_ATTR);
    this.knoten.textContent = schluessel ? this.uebersetze(schluessel) : dashIfEmpty(klartext);
  }
}
