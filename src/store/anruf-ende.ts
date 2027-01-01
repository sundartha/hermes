import type { BeendeterAnruf, GespeicherterAnruf } from "../begriffe/eingang.ts";
import { getCall, type AnrufRef } from "./zustand/grundzugriffe.ts";

type Anrufdatensatz = AnrufRef & Pick<GespeicherterAnruf, "status" | "endedAt" | "summary">;

interface Anrufbestand {
  calls: Anrufdatensatz[];
}

export function setzeEnde(bestand: Anrufbestand, callId: string, { status, endedAt }: Pick<BeendeterAnruf, "status" | "endedAt">): void {
  const gespeichert = getCall(bestand, callId);
  if (!gespeichert) return;
  gespeichert.status = status;
  gespeichert.endedAt = endedAt;
}

export function setzeZusammenfassung(bestand: Anrufbestand, callId: string, summary: string | null): void {
  const gespeichert = getCall(bestand, callId);
  if (gespeichert) gespeichert.summary = summary;
}
