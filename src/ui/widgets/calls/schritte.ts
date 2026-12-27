import { zeigeNaechsteSchritte, type SchrittSeite } from "../gemeinsam/naechste-schritte.ts";
import type { Knoten } from "./knoten.ts";

export function schritteSetzen(seite: SchrittSeite<Knoten>, zeile: Knoten, anruf: unknown): void {
  const vorhanden = zeile.querySelector("[data-next-steps]");
  if (vorhanden) {
    zeigeNaechsteSchritte(seite, vorhanden, anruf);
    return;
  }
  const schritte = seite.doc.createElement("div");
  schritte.setAttribute("data-next-steps", "");
  if (!zeigeNaechsteSchritte(seite, schritte, anruf)) return;
  const titel = seite.doc.createElement("div");
  titel.className = "chat-titel";
  seite.beschrifte(titel, "Next steps");
  const block = seite.doc.createElement("div");
  block.className = "schritte";
  block.appendChild(titel);
  block.appendChild(schritte);
  zeile.appendChild(block);
}
