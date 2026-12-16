import {
  claimOutageAlert,
  closeOutageAlert,
  openOutageAlert,
  platformHoldEscalationCandidates,
} from "./nummern.ts";

type Marken = Parameters<typeof openOutageAlert>[0];
type Marker = ReturnType<typeof openOutageAlert>;
type Frei = (marker: Marker) => boolean;
interface Zeitpunkt { bucket: string; nowMs: number }
interface CodeZeitpunkt { code: string; nowMs: number }

export function sendeplatzReserviert(state: Marken, { bucket, nowMs }: Zeitpunkt): boolean {
  const reserviertAm = new Date(nowMs).toISOString();
  return state.outageAlerts.some((alert) => alert.code === bucket && alert.lastAttemptAt === reserviertAm);
}

export function sendeplatzReservieren(state: Marken, { bucket, nowMs, frei }: Zeitpunkt & { frei: Frei }): boolean {
  if (!frei(openOutageAlert(state, bucket))) return false;
  claimOutageAlert(state, { code: bucket, nowMs, sent: true, channels: [] });
  return true;
}

export function urteilClaimen<Anrufe, Urteil>(
  state: Marken,
  {
    bucket,
    nowMs,
    beurteile,
    istAlarm,
  }: Zeitpunkt & {
    beurteile: (lage: { calls: Anrufe; marker: Marker }) => Urteil;
    istAlarm: (urteil: Urteil) => boolean;
  },
  calls: Anrufe,
): Urteil {
  const ergebnis = beurteile({ calls, marker: openOutageAlert(state, bucket) });
  if (istAlarm(ergebnis)) claimOutageAlert(state, { code: bucket, nowMs, sent: true, channels: [] });
  return ergebnis;
}

export function alarmVersendet(state: Marken, { code, nowMs, channels }: CodeZeitpunkt & { channels: string[] }): void {
  claimOutageAlert(state, { code, nowMs, sent: true, channels });
}

export function notizClaimen(state: Marken, { code, nowMs }: CodeZeitpunkt): void {
  claimOutageAlert(state, { code, nowMs });
}

export function markerSchliessen(state: Marken, { code, nowMs }: CodeZeitpunkt): void {
  closeOutageAlert(state, { code, nowMs });
}

export function offeneMarkerSchliessen(
  state: Marken,
  { istZuSchliessen, nowMs }: { istZuSchliessen: (code: string) => boolean; nowMs: number },
): number {
  const offene = state.outageAlerts.filter((alert) => alert.closedAt === null && istZuSchliessen(alert.code));
  for (const marker of offene) closeOutageAlert(state, { code: marker.code, nowMs });
  return offene.length;
}

export function holdEskalationClaimen(
  state: Marken,
  { bucket, nowMs, frei = (marker: Marker) => !marker }: Zeitpunkt & { frei?: Frei },
): boolean {
  if (!frei(openOutageAlert(state, bucket))) return false;
  claimOutageAlert(state, { code: bucket, nowMs, sent: true, channels: [] });
  return true;
}

export function selbsttestClaimen(
  state: Marken,
  { bucket, nowMs, faellig }: Zeitpunkt & { faellig: Frei },
): boolean {
  const istFaellig = faellig(openOutageAlert(state, bucket));
  if (istFaellig) claimOutageAlert(state, { code: bucket, nowMs, sent: true, channels: [] });
  return istFaellig;
}

export function offeneAusfallZustand<Anrufe>(
  state: Marken,
  calls: Anrufe,
): { calls: Anrufe; outageAlerts: Marken["outageAlerts"] } {
  return { calls, outageAlerts: state.outageAlerts.filter((alert) => alert.closedAt === null) };
}

export function offeneMarkerListe(state: Marken): Marken["outageAlerts"] {
  return state.outageAlerts.filter((alert) => alert.closedAt === null);
}

export function offenerMarker(state: Marken, { code }: { code: string }): Marker {
  return openOutageAlert(state, code);
}

export function holdKandidaten(
  state: Parameters<typeof platformHoldEscalationCandidates>[0],
  { nowMs, maxAgeMs }: { nowMs: number; maxAgeMs: number },
): ReturnType<typeof platformHoldEscalationCandidates> {
  return platformHoldEscalationCandidates(state, { nowMs, maxAgeMs });
}
