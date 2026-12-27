import { feld } from "../gemeinsam/ist-objekt.ts";
import { zeigeNaechsteSchritte } from "../gemeinsam/naechste-schritte.ts";
import type { Anzeige } from "./anzeige.ts";
import type { Knoten } from "./fenster.ts";

interface Beitrag {
  role: "agent" | "counterparty";
  text: string;
}

function alsBeitrag(wert: unknown): Beitrag[] {
  const role = feld(wert, "role");
  const text = feld(wert, "text");
  if (role !== "agent" && role !== "counterparty") return [];
  return typeof text === "string" && text.trim().length > 0 ? [{ role, text }] : [];
}

function leere(behaelter: Knoten): void {
  while (behaelter.firstChild) behaelter.removeChild(behaelter.firstChild);
}

function spanne(anzeige: Anzeige, klasse: string): Knoten {
  const span = anzeige.doc.createElement("span");
  span.className = klasse;
  return span;
}

function beitragKnoten(anzeige: Anzeige, klasse: string, beitrag: Beitrag): Knoten {
  const block = anzeige.doc.createElement("div");
  block.className = klasse;
  const wer = spanne(anzeige, "who");
  if (beitrag.role === "agent") wer.textContent = "Hermes";
  else anzeige.feldVon(wer).schreibe("Other party");
  const gesagt = anzeige.doc.createElement("span");
  gesagt.textContent = beitrag.text;
  block.appendChild(wer);
  block.appendChild(gesagt);
  return block;
}

export function renderTranscriptLines(anzeige: Anzeige, zeilen: unknown[]): void {
  const behaelter = anzeige.slot("last_transcript_lines");
  if (!behaelter) return;
  leere(behaelter);
  for (const beitrag of zeilen.flatMap(alsBeitrag)) behaelter.appendChild(beitragKnoten(anzeige, "turn", beitrag));
}

export function applyNextSteps(anzeige: Anzeige, daten: unknown): void {
  const liste = anzeige.element("[data-next-steps]");
  if (!liste) return;
  const seite = {
    doc: anzeige.doc,
    beschrifte: (knoten: Knoten, schluessel: string) => {
      anzeige.feldVon(knoten).schreibe(schluessel);
    },
  };
  anzeige.setRowVisible("next_steps", zeigeNaechsteSchritte(seite, liste, daten));
}
