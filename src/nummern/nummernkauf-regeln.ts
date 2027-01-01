import {
  DEFAULT_PROVIDER,
  REQUEST_NUMBER_REASON,
  DEFAULT_COUNTRY,
  NUMBER_STATUS,
  PROVISIONING_JOB_STATUS,
  KUNDENZUSTAND,
  findNumber,
  liveNumbers,
  normNum,
  tenantHasLiveNumber,
  tenantActiveSubscriber,
  tenantMayRequestNumber,
  type GespeicherteNummer,
  type KycStufe,
  type MitNummern,
  type Nummernauftrag,
} from "../begriffe/eingang.ts";
import { newIdImZustand as newId } from "../store/eingang.js";
import { ok, fehler, type Ergebnis } from "../utils/eingang.ts";
import { findTenant, type Kaufbild, type MitKunden } from "./nummern-regeln.ts";

type KundenUndNummern = MitKunden & MitNummern;

export function kaufNummer({ tenantId, provider, country }: { tenantId: string; provider: string; country: string }): GespeicherteNummer {
  return {
    id: newId("num"),
    e164: null,
    tenantId,
    provider,
    country,
    status: NUMBER_STATUS.PROVISIONING,
    providerNumberId: null,
  };
}

export function startnummer(
  e164: string,
  {
    tenantId,
    provider = DEFAULT_PROVIDER,
    country = DEFAULT_COUNTRY,
  }: { tenantId: string; provider?: string | undefined; country?: string },
): GespeicherteNummer | null {
  const norm = normNum(e164);
  if (!norm) return null;
  return {
    id: newId("num"),
    e164: norm,
    tenantId,
    provider,
    country,
    status: NUMBER_STATUS.ACTIVE,
    providerNumberId: null,
  };
}

export function requestNumber(
  bild: KundenUndNummern,
  {
    tenantId,
    provider = DEFAULT_PROVIDER,
    country = DEFAULT_COUNTRY,
    maxNumbersPerTenant,
  }: {
    tenantId: string;
    provider?: string;
    country?: string | undefined;
    maxNumbersPerTenant: number;
  },
): Ergebnis<{ number: GespeicherteNummer }> {
  if (!tenantMayRequestNumber(findTenant(bild, tenantId)))
    return fehler(REQUEST_NUMBER_REASON.TENANT_INACTIVE);
  if (liveNumbers(bild, tenantId).length >= maxNumbersPerTenant)
    return fehler(REQUEST_NUMBER_REASON.TENANT_CAP);
  const number = kaufNummer({ tenantId, provider, country });
  bild.numbers.push(number);
  return ok({ number });
}

export function kaufAufgegebenFuer(bild: MitNummern, tenantId: string): boolean {
  return bild.numbers.some(
    (number) => number.tenantId === tenantId && Boolean(number.kaufAufgegebenAt) && number.status !== NUMBER_STATUS.RELEASED,
  );
}

function mandantIstAktiverKunde(bild: MitKunden, tenantId: string): boolean {
  return findTenant(bild, tenantId)?.stripeAboZustand === KUNDENZUSTAND.AKTIV;
}

export function mandantenMitHaengenderNummer(bild: KundenUndNummern): string[] {
  const haengende = bild.numbers.filter((number) => number.status === NUMBER_STATUS.PROVISIONING);
  const aktive = haengende.filter((number) => mandantIstAktiverKunde(bild, number.tenantId));
  return [...new Set(aktive.map((number) => number.tenantId))];
}

export function aktiveKundenOhneNummer(bild: KundenUndNummern): string[] {
  return bild.tenants
    .map((tenant) => tenant.id)
    .filter(
      (tenantId) =>
        mandantIstAktiverKunde(bild, tenantId) &&
        !tenantHasLiveNumber(bild, tenantId) &&
        !kaufAufgegebenFuer(bild, tenantId),
    );
}

const PROVISION_CLOSE_NUMBER_STATUS: readonly string[] = [
  NUMBER_STATUS.ACTIVE,
  NUMBER_STATUS.FAILED,
  NUMBER_STATUS.RELEASED,
];

export function redriveAgeHoldReason(
  job: { createdAt?: string | null },
  nowMs: number,
  maxAgeMs: number,
): string | null {
  const createdMs = Date.parse(job.createdAt ?? "");
  if (!job.createdAt || Number.isNaN(createdMs)) return "unknown_age";
  if (nowMs - createdMs > maxAgeMs) return "too_old";
  return null;
}

export function classifyQueuedProvisioningJobs(
  bild: Kaufbild,
  { nowMs, maxAgeMs, kycMinLevel }: { nowMs: number; maxAgeMs: number; kycMinLevel: KycStufe },
): { close: Nummernauftrag[]; hold: { job: Nummernauftrag; reason: string }[]; redrive: Nummernauftrag[] } {
  const buckets: {
    close: Nummernauftrag[];
    hold: { job: Nummernauftrag; reason: string }[];
    redrive: Nummernauftrag[];
  } = { close: [], hold: [], redrive: [] };
  for (const job of bild.provisioningJobs) {
    if (job.status !== PROVISIONING_JOB_STATUS.QUEUED) continue;
    const number = findNumber(bild, job.numberId);
    if (!number || PROVISION_CLOSE_NUMBER_STATUS.includes(number.status)) {
      buckets.close.push(job);
      continue;
    }
    if (!tenantActiveSubscriber(findTenant(bild, job.tenantId), kycMinLevel)) {
      buckets.hold.push({ job, reason: "no_active_subscriber" });
      continue;
    }
    const ageHoldReason = redriveAgeHoldReason(job, nowMs, maxAgeMs);
    if (ageHoldReason) {
      buckets.hold.push({ job, reason: ageHoldReason });
      continue;
    }
    buckets.redrive.push(job);
  }
  return buckets;
}

export const FREMDER_AUFTRAG = "fremd";

export interface Besitzlage {
  eigene: string | null;
  lebende: unknown[] | null;
}

export function auftragHaltGrund(besitzer: string | null, { eigene, lebende }: Besitzlage): "lebenszeichen_unlesbar" | typeof FREMDER_AUFTRAG | null {
  if (!besitzer || besitzer === eigene) return null;
  if (!Array.isArray(lebende)) return "lebenszeichen_unlesbar";
  return lebende.includes(besitzer) ? FREMDER_AUFTRAG : null;
}
