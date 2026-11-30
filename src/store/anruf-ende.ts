import { getCall, type AnrufRef } from "./zustand/grundzugriffe.ts";

interface Anrufdatensatz extends AnrufRef {
  status: string;
  endedAt?: string | null;
  summary?: string | null;
}

interface Anrufbestand {
  calls: Anrufdatensatz[];
}

export function setzeEnde(bestand: Anrufbestand, callId: string, { status, endedAt }: { status: string; endedAt: string }): void {
  const gespeichert = getCall(bestand, callId);
  if (!gespeichert) return;
  gespeichert.status = status;
  gespeichert.endedAt = endedAt;
}

export function setzeZusammenfassung(bestand: Anrufbestand, callId: string, summary: string | null): void {
  const gespeichert = getCall(bestand, callId);
  if (gespeichert) gespeichert.summary = summary;
}
