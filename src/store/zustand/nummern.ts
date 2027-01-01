import {
  DEFAULT_PROVIDER,
  SWAP_ATTEMPTS_MAX,
  TAUSCH_ERGEBNIS,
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
} from "../../begriffe/eingang.ts";
import { ok, fehler, type Ergebnis } from "../../utils/eingang.ts";
import { newId, tenantsOf } from "./grundlagen.js";
import { findTenant, type MandantZustand } from "./grundzugriffe.ts";

interface MitJobs { provisioningJobs: Nummernauftrag[] }
type MandantUndNummern = MandantZustand & MitNummern;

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

export function requestNumber(
  bild: MandantUndNummern,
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

export interface ErsatzLage {
  altStatus: string;
  spur: { attempts: number } | null;
  ersatz: { status: string; e164: string | null } | null;
  anspruchGilt: boolean;
}

export type ErsatzSchritt = "neu" | "fertig" | "fortsetzen";

function ersatzKaufBestaetigt(ersatz: { status: string; e164: string | null }): boolean {
  return ersatz.status === NUMBER_STATUS.PROVISIONING && Boolean(ersatz.e164);
}

function ersatzFortsetzen({ spur, ersatz, anspruchGilt }: ErsatzLage & { spur: { attempts: number } }): Ergebnis<ErsatzSchritt> {
  if (ersatz?.status === NUMBER_STATUS.ACTIVE) return ok("fertig");
  if (!ersatz || ersatz.status === NUMBER_STATUS.RELEASED || spur.attempts >= SWAP_ATTEMPTS_MAX || ersatzKaufBestaetigt(ersatz))
    return fehler(TAUSCH_ERGEBNIS.MANUELL);
  if (anspruchGilt) return fehler(TAUSCH_ERGEBNIS.KAUF_FEHLGESCHLAGEN);
  return ok("fortsetzen");
}

export function ersatzEntscheidung(lage: ErsatzLage): Ergebnis<ErsatzSchritt> {
  if (lage.spur) return ersatzFortsetzen({ ...lage, spur: lage.spur });
  if (lage.altStatus !== NUMBER_STATUS.ACTIVE) return fehler(TAUSCH_ERGEBNIS.KAUF_FEHLGESCHLAGEN);
  return ok("neu");
}

export function kaufAufgegebenFuer(bild: MitNummern, tenantId: string): boolean {
  return bild.numbers.some(
    (number) => number.tenantId === tenantId && Boolean(number.kaufAufgegebenAt) && number.status !== NUMBER_STATUS.RELEASED,
  );
}

export function mandantIstAktiverKunde(bild: MandantZustand, tenantId: string): boolean {
  return findTenant(bild, tenantId)?.stripeAboZustand === KUNDENZUSTAND.AKTIV;
}

export function mandantenMitHaengenderNummer(bild: MandantUndNummern): string[] {
  const haengende = bild.numbers.filter((number) => number.status === NUMBER_STATUS.PROVISIONING);
  const aktive = haengende.filter((number) => mandantIstAktiverKunde(bild, number.tenantId));
  return [...new Set(aktive.map((number) => number.tenantId))];
}

export function aktiveKundenOhneNummer(bild: MandantUndNummern): string[] {
  return tenantsOf(bild)
    .map((tenant) => tenant.id)
    .filter(
      (tenantId) =>
        mandantIstAktiverKunde(bild, tenantId) &&
        !tenantHasLiveNumber(bild, tenantId) &&
        !kaufAufgegebenFuer(bild, tenantId),
    );
}

const PROVISION_CLOSE_NUMBER_STATUS = new Set<string>([
  NUMBER_STATUS.ACTIVE,
  NUMBER_STATUS.FAILED,
  NUMBER_STATUS.RELEASED,
]);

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
  bild: MandantUndNummern & MitJobs,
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
    if (!number || PROVISION_CLOSE_NUMBER_STATUS.has(number.status)) {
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

export function startnummer(
  e164: string,
  {
    tenantId,
    provider = DEFAULT_PROVIDER,
    country = DEFAULT_COUNTRY,
  }: { tenantId: string; provider?: string; country?: string },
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
