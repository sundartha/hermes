import { feld } from "../gemeinsam/ist-objekt.ts";

export interface Beitrag {
  role: "agent" | "counterparty";
  text: string;
}

function alsBeitrag(wert: unknown): Beitrag[] {
  const role = feld(wert, "role");
  const text = feld(wert, "text");
  if (role !== "agent" && role !== "counterparty") return [];
  return typeof text === "string" && text.trim().length > 0 ? [{ role, text }] : [];
}

export function alsBeitraege(zeilen: readonly unknown[]): Beitrag[] {
  return zeilen.flatMap(alsBeitrag);
}
