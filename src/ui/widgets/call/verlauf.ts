import { feld } from "../gemeinsam/ist-objekt.ts";
import type { Anzeige } from "./anzeige.ts";
import type { Dokument, Knoten } from "./fenster.ts";
import { nextStepTime } from "./ergebnis.ts";
import { eintrag, NEXT_STEP_KEYS } from "./konstanten.ts";

interface Beitrag {
  role: "agent" | "counterparty";
  text: string;
}

interface Schritt {
  type: unknown;
  text: string;
  at: unknown;
}

function alsBeitrag(wert: unknown): Beitrag[] {
  const role = feld(wert, "role");
  const text = feld(wert, "text");
  if (role !== "agent" && role !== "counterparty") return [];
  return typeof text === "string" && text.trim().length > 0 ? [{ role, text }] : [];
}

function alsSchritt(wert: unknown): Schritt[] {
  const text = feld(wert, "text");
  if (typeof text !== "string" || text.trim().length === 0) return [];
  return [{ type: feld(wert, "type"), text, at: feld(wert, "at") }];
}

export function pageLanguage(doc: Dokument): string | undefined {
  const lang = feld(doc.documentElement, "lang");
  if (typeof lang !== "string") return undefined;
  const [haupt] = lang.split("-");
  return haupt === "" ? undefined : haupt;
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

export function applyTranscript(anzeige: Anzeige, meta: unknown): void {
  const behaelter = anzeige.element("[data-chat]");
  if (!behaelter) return;
  leere(behaelter);
  const transkript = feld(meta, "transcript");
  const beitraege = Array.isArray(transkript) ? transkript.flatMap(alsBeitrag) : [];
  for (const beitrag of beitraege) behaelter.appendChild(beitragKnoten(anzeige, "bubble " + beitrag.role, beitrag));
  anzeige.setRowVisible("chat", beitraege.length > 0);
}

function schrittZeile(anzeige: Anzeige, schritt: Schritt): Knoten {
  const zeile = anzeige.doc.createElement("div");
  zeile.className = "schritt";
  const art = spanne(anzeige, "art");
  anzeige.feldVon(art).schreibe(eintrag(NEXT_STEP_KEYS, schritt.type) ?? "Other");
  const text = anzeige.doc.createElement("span");
  text.textContent = schritt.text;
  zeile.appendChild(art);
  zeile.appendChild(text);
  if (typeof schritt.at === "string" && schritt.at.length > 0) {
    const wann = anzeige.doc.createElement("span");
    wann.textContent = nextStepTime(schritt.at, pageLanguage(anzeige.doc));
    zeile.appendChild(wann);
  }
  return zeile;
}

export function applyNextSteps(anzeige: Anzeige, daten: unknown): void {
  const behaelter = anzeige.element("[data-next-steps]");
  if (!behaelter) return;
  leere(behaelter);
  const roh = feld(daten, "next_steps");
  const schritte = Array.isArray(roh) ? roh.flatMap(alsSchritt) : [];
  for (const schritt of schritte) behaelter.appendChild(schrittZeile(anzeige, schritt));
  anzeige.setRowVisible("next_steps", schritte.length > 0);
}
