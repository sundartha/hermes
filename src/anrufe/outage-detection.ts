import { MS_PER_MINUTE } from "../utils/eingang.ts";
import { type GespeicherterAnruf, reasonWithoutCarrier } from "../begriffe/eingang.ts";

export type AusfallAnruf = Pick<
  GespeicherterAnruf,
  | "tenantId"
  | "direction"
  | "costProfile"
  | "answeredAt"
  | "endedAt"
  | "failureReason"
  | "elevenlabsConversationId"
> & { elFallbackAt: GespeicherterAnruf["elFallbackAt"] | Date };

export interface Zaehlweise {
  zaehltMit: (call: AusfallAnruf) => boolean;
  belegtErfolg: (call: AusfallAnruf) => boolean;
  belegtFehler: (call: AusfallAnruf, bucket: string) => boolean;
}

export interface AusfallFenster {
  fehler: number;
  versuche: number;
  erfolge: number;
  tenants: number;
}

interface Marker {
  reportedAt?: string | null | undefined;
  lastAttemptAt?: string | null | undefined;
}

interface Schwellen {
  windowMs: number;
  minFailures: number;
  minAttempts: number;
  failSharePercent: number;
  debounceMs: number;
  retryMs: number;
}

export const OUTAGE_VERDICT = Object.freeze({
  OFF: "aus",
  NONE: "kein-befund",
  FIRST: "erstbefund",
  ALERT: "alarm",
  RECOVERED: "erholt",
});

export const MIN_TENANTS_SHARED_FAULT = 2;

const PERCENT_BASE = 100;

export const outageBucket = reasonWithoutCarrier;

export const ZAEHLWEISE_OUTBOUND: Readonly<Zaehlweise> = Object.freeze({
  zaehltMit: (call: AusfallAnruf) => call.direction === "outbound",
  belegtErfolg: (call: AusfallAnruf) => Boolean(call.answeredAt),
  belegtFehler: (call: AusfallAnruf, bucket: string) => outageBucket(call.failureReason) === bucket,
});

export function outageWindow(
  calls: AusfallAnruf[],
  {
    nowMs,
    windowMs,
    bucket,
    zaehlweise = ZAEHLWEISE_OUTBOUND,
  }: { nowMs: number; windowMs: number; bucket: string; zaehlweise?: Zaehlweise },
): AusfallFenster {
  const zahlen: AusfallFenster = { fehler: 0, versuche: 0, erfolge: 0, tenants: 0 };
  const betroffeneTenants = new Set<string>();
  for (const call of calls) {
    if (!zaehlweise.zaehltMit(call)) continue;
    const endedMs = Date.parse(call.endedAt ?? "");
    if (Number.isNaN(endedMs) || Math.abs(endedMs - nowMs) > windowMs) continue;
    zahlen.versuche += 1;
    if (zaehlweise.belegtErfolg(call)) {
      zahlen.erfolge += 1;
      continue;
    }
    if (!zaehlweise.belegtFehler(call, bucket)) continue;
    zahlen.fehler += 1;
    betroffeneTenants.add(call.tenantId);
  }
  zahlen.tenants = betroffeneTenants.size;
  return zahlen;
}

export function meldeErlaubt(
  marker: Marker,
  nowMs: number,
  { debounceMs, retryMs }: { debounceMs: number; retryMs: number },
): boolean {
  if (marker.reportedAt) return nowMs - Date.parse(marker.reportedAt) >= debounceMs;
  if (marker.lastAttemptAt) return nowMs - Date.parse(marker.lastAttemptAt) >= retryMs;
  return true;
}

function kleinesVolumenAlarm(fenster: AusfallFenster, schwellen: Schwellen): boolean {
  return (
    fenster.versuche < schwellen.minAttempts &&
    fenster.fehler >= schwellen.minFailures &&
    (fenster.erfolge === 0 || fenster.tenants >= MIN_TENANTS_SHARED_FAULT)
  );
}

function skalaAlarm(fenster: AusfallFenster, schwellen: Schwellen): boolean {
  return (
    fenster.versuche >= schwellen.minAttempts &&
    fenster.fehler * PERCENT_BASE >= fenster.versuche * schwellen.failSharePercent
  );
}

export function beurteileAusfall({
  fenster,
  marker,
  schwellen,
  nowMs,
}: {
  fenster: AusfallFenster;
  marker: Marker | null | undefined;
  schwellen: Schwellen;
  nowMs: number;
}): { urteil: string; zahlen: AusfallFenster } {
  if (schwellen.windowMs === 0) return { urteil: OUTAGE_VERDICT.OFF, zahlen: fenster };
  if (fenster.fehler === 0) {
    const erholtBelegt = !!marker && fenster.erfolge > 0;
    return { urteil: erholtBelegt ? OUTAGE_VERDICT.RECOVERED : OUTAGE_VERDICT.NONE, zahlen: fenster };
  }
  const alarmBedingungErfuellt = kleinesVolumenAlarm(fenster, schwellen) || skalaAlarm(fenster, schwellen);
  if (alarmBedingungErfuellt && (!marker || meldeErlaubt(marker, nowMs, schwellen)))
    return { urteil: OUTAGE_VERDICT.ALERT, zahlen: fenster };
  return { urteil: marker ? OUTAGE_VERDICT.NONE : OUTAGE_VERDICT.FIRST, zahlen: fenster };
}

export function alarmZeile({
  code,
  zahlen,
  regel,
  windowMs,
}: {
  code: string;
  zahlen: AusfallFenster;
  regel: string;
  windowMs: number;
}): string {
  const fensterMin = Math.round(windowMs / MS_PER_MINUTE);
  return (
    "Hermes Betriebsmeldung\n" +
    `klasse=${code} fehler=${String(zahlen.fehler)} versuche=${String(zahlen.versuche)} ` +
    `erfolge=${String(zahlen.erfolge)} tenants=${String(zahlen.tenants)} fenster_min=${String(fensterMin)} regel=${regel}`
  );
}
