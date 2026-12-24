import {
  DEFAULT_PROVIDER,
  PROVIDER,
  NUMBER_SWAP_JOB,
  SWAP_ATTEMPTS_MAX,
  TAUSCH_ERGEBNIS,
  GLOBAL_CAP_REASON,
  REQUEST_NUMBER_REASON,
  NUMBER_HOLD_REASON,
} from "../../begriffe/nummern-vergabe.ts";
import { DEFAULT_COUNTRY } from "../../begriffe/sprache-zeit.ts";
import { NUMBER_STATUS, PROVISIONING_JOB_STATUS } from "../../begriffe/nummern.ts";
import { ANRUF_AKTIV } from "../../begriffe/anruf-zustand.ts";
import { KUNDENZUSTAND } from "../../begriffe/abrechnung.ts";
import { BOOTSTRAP_TENANT_ID } from "../../begriffe/mandant.ts";
import { hatKaufbareVorwahl, normNum } from "../../begriffe/rufnummern.ts";
import { ok, fehler, type Ergebnis } from "../../utils/ergebnis.ts";
import { newId, tenantsOf } from "./grundlagen.js";
import { swapKey, ersatzZuAlterNummer } from "./tauschschluessel.ts";
export { swapKey, ersatzZuAlterNummer } from "./tauschschluessel.ts";
import { spendMonthKeyOf } from "./nutzung.js";
import {
  findNumber,
  findTenant,
  tenantActiveSubscriber,
  tenantMayRequestNumber,
  type KycStufe,
  type Mandant,
  type MandantZustand,
  type Nummer,
} from "./mandant.ts";
import { jetztDatum } from "../../utils/zeitquelle.ts";

interface Nummernsatz extends Nummer {
  provider?: string;
  country?: string | undefined;
  providerNumberId?: string | null;
  providerAgentPhoneNumberId?: string | null;
  monthlyCostCents?: number;
  elInboundTrunkBelegtAt?: string | null;
  elInboundTrunkZugangFp?: string | null;
  kaufAufgegebenAt?: string | null;
}

interface Bereitstellung {
  id: string;
  numberId: string;
  tenantId: string;
  kind: string;
  status: string;
  idempotencyKey: string;
  attempts: number;
  lastError: string | null;
  createdAt?: string | null;
}

interface PlattformBindung {
  id: string;
  e164: string;
  purpose: string;
  provider: string;
  tenantId: string | null;
  providerNumberId: string | null;
  boundAt: string;
  releasedAt: string | null;
  note: string | null;
}

interface NummernAnruf {
  status: string;
  from?: string | null;
  to?: string | null;
}

interface GebuchterMonat {
  numberId: string;
  occurredAt: string;
}

interface MitNummern { numbers: Nummernsatz[] }
interface MitJobs { provisioningJobs: Bereitstellung[] }
interface MitBindungen { platformNumberUse: PlattformBindung[] }
interface MitAnrufen { calls: NummernAnruf[] }
type MandantUndNummern = Omit<MandantZustand, "numbers"> & MitNummern;
export type NummernZustand = MandantUndNummern &
  MitJobs &
  MitBindungen &
  MitAnrufen;

type Kennung = string | null | undefined;

function occupiesCapacity(number: Nummernsatz): boolean {
  return number.status !== NUMBER_STATUS.RELEASED && number.status !== NUMBER_STATUS.FAILED;
}

function liveNumbers(bild: MitNummern, tenantId: string | null = null): Nummernsatz[] {
  return bild.numbers.filter((number) => occupiesCapacity(number) && (tenantId == null || number.tenantId === tenantId));
}

export function tenantHasLiveNumber(bild: MitNummern, tenantId: string): boolean {
  return liveNumbers(bild, tenantId).length > 0;
}

function markNumberProvisionSkipped(tenant: Mandant, reason: string): void {
  tenant.numberProvisionSkipReason = reason;
  tenant.numberProvisionSkipAt = jetztDatum().toISOString();
}

function clearNumberProvisionSkip(tenant: Mandant): void {
  tenant.numberProvisionSkipReason = null;
  tenant.numberProvisionSkipAt = null;
}

export function kaufVermerkSetzen(stand: MandantZustand, tenantId: string, grund: string | null): void {
  const tenant = findTenant(stand, tenantId);
  if (!tenant) return;
  if (grund) markNumberProvisionSkipped(tenant, grund);
  else clearNumberProvisionSkip(tenant);
}

export function kaufNummer({ tenantId, provider, country }: { tenantId: string; provider: string; country: string }): Nummernsatz {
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
    maxNumbers,
    maxNumbersPerTenant,
  }: {
    tenantId: string;
    provider?: string;
    country?: string | undefined;
    maxNumbers: number;
    maxNumbersPerTenant: number;
  },
): Ergebnis<{ number: Nummernsatz }> {
  const tenant = findTenant(bild, tenantId);
  if (!tenant || !tenantMayRequestNumber(bild, tenantId))
    return fehler(REQUEST_NUMBER_REASON.TENANT_INACTIVE);
  if (liveNumbers(bild).length >= maxNumbers) {
    markNumberProvisionSkipped(tenant, GLOBAL_CAP_REASON);
    return fehler(GLOBAL_CAP_REASON);
  }
  if (liveNumbers(bild, tenantId).length >= maxNumbersPerTenant)
    return fehler(REQUEST_NUMBER_REASON.TENANT_CAP);
  const number = kaufNummer({ tenantId, provider, country });
  bild.numbers.push(number);
  clearNumberProvisionSkip(tenant);
  return ok({ number });
}

function findSwapTrace(bild: MitJobs, oldNumberId: string): Bereitstellung | undefined {
  return bild.provisioningJobs.find(
    (job) => job.kind === NUMBER_SWAP_JOB && job.idempotencyKey === swapKey(oldNumberId),
  );
}

function replacementNumberFor(bild: MitJobs & MitNummern, oldNumberId: string): Nummernsatz | null {
  const trace = findSwapTrace(bild, oldNumberId);
  return trace ? findNumber(bild, trace.numberId) : null;
}

function hasActiveBuyableNumber(bild: MitNummern, tenantId: string): boolean {
  return bild.numbers.some(
    (number) =>
      number.tenantId === tenantId &&
      number.status === NUMBER_STATUS.ACTIVE &&
      hatKaufbareVorwahl(number.e164),
  );
}

function isPlatformNumber(bild: MitNummern & MitBindungen, number: Nummernsatz): boolean {
  if (number.tenantId === BOOTSTRAP_TENANT_ID) return true;
  return platformNumberBindings(bild, number.e164).length > 0;
}

function isSwapCandidate(bild: MandantUndNummern & MitJobs & MitBindungen, number: Nummernsatz): boolean {
  if (number.status !== NUMBER_STATUS.ACTIVE || !number.e164 || !number.providerNumberId) return false;
  if (hatKaufbareVorwahl(number.e164) || isPlatformNumber(bild, number)) return false;
  if (!tenantMayRequestNumber(bild, number.tenantId)) return false;
  return replacementNumberFor(bild, number.id) !== null || !hasActiveBuyableNumber(bild, number.tenantId);
}

export function nummerntauschKandidaten(bild: MandantUndNummern & MitJobs & MitBindungen): Nummernsatz[] {
  return bild.numbers.filter((number) => isSwapCandidate(bild, number));
}

export interface ErsatzLage {
  altStatus: string;
  spur: { attempts: number } | null;
  ersatz: { status: string; e164: string | null } | null;
  anspruchGilt: boolean;
  lebendOhneErsatz: number;
  maxNumbers: number;
}

export type ErsatzSchritt = "neu" | "fertig" | "fortsetzen";

function ersatzKaufBestaetigt(ersatz: { status: string; e164: string | null }): boolean {
  return ersatz.status === NUMBER_STATUS.PROVISIONING && Boolean(ersatz.e164);
}

function ersatzFortsetzen({ spur, ersatz, anspruchGilt, lebendOhneErsatz, maxNumbers }: ErsatzLage & { spur: { attempts: number } }): Ergebnis<ErsatzSchritt> {
  if (ersatz?.status === NUMBER_STATUS.ACTIVE) return ok("fertig");
  if (!ersatz || ersatz.status === NUMBER_STATUS.RELEASED || spur.attempts >= SWAP_ATTEMPTS_MAX || ersatzKaufBestaetigt(ersatz))
    return fehler(TAUSCH_ERGEBNIS.MANUELL);
  if (anspruchGilt) return fehler(TAUSCH_ERGEBNIS.KAUF_FEHLGESCHLAGEN);
  if (lebendOhneErsatz >= maxNumbers) return fehler(TAUSCH_ERGEBNIS.PLATTFORMDECKE);
  return ok("fortsetzen");
}

export function ersatzEntscheidung(lage: ErsatzLage): Ergebnis<ErsatzSchritt> {
  if (lage.spur) return ersatzFortsetzen({ ...lage, spur: lage.spur });
  if (lage.altStatus !== NUMBER_STATUS.ACTIVE) return fehler(TAUSCH_ERGEBNIS.KAUF_FEHLGESCHLAGEN);
  if (lage.lebendOhneErsatz >= lage.maxNumbers) return fehler(TAUSCH_ERGEBNIS.PLATTFORMDECKE);
  return ok("neu");
}

function isOpenBinding(binding: PlattformBindung): boolean {
  return binding.releasedAt === null;
}

export function platformNumberBindings(bild: MitBindungen, e164: Kennung): PlattformBindung[] {
  if (!e164) return [];
  return bild.platformNumberUse.filter((binding) => binding.e164 === e164 && isOpenBinding(binding));
}

export function openPlatformBindingByPurpose(bild: MitBindungen, purpose: string): PlattformBindung | undefined {
  return bild.platformNumberUse.find((binding) => binding.purpose === purpose && isOpenBinding(binding));
}

function bindingBelongsTo(binding: PlattformBindung, tenantId: string): boolean {
  return binding.tenantId === tenantId;
}

export function activeCallOnNumber(bild: MitAnrufen, e164: Kennung): boolean {
  return (
    Boolean(e164) &&
    bild.calls.some((call) => call.status === ANRUF_AKTIV && (call.from === e164 || call.to === e164))
  );
}

export function numberBusyReason(
  bild: MitBindungen & MitAnrufen,
  number: Nummernsatz,
  { forTenantId = null }: { forTenantId?: string | null } = {},
): string | null {
  const bindings = platformNumberBindings(bild, number.e164);
  const blockedByForeignBinding = bindings.some(
    (binding) => forTenantId === null || !bindingBelongsTo(binding, forTenantId),
  );
  if (blockedByForeignBinding) return NUMBER_HOLD_REASON.PLATFORM_IN_USE;
  if (activeCallOnNumber(bild, number.e164)) return NUMBER_HOLD_REASON.ACTIVE_CALL;
  return null;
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
): { close: Bereitstellung[]; hold: { job: Bereitstellung; reason: string }[]; redrive: Bereitstellung[] } {
  const buckets: {
    close: Bereitstellung[];
    hold: { job: Bereitstellung; reason: string }[];
    redrive: Bereitstellung[];
  } = { close: [], hold: [], redrive: [] };
  for (const job of bild.provisioningJobs) {
    if (job.status !== PROVISIONING_JOB_STATUS.QUEUED) continue;
    const number = findNumber(bild, job.numberId);
    if (!number || PROVISION_CLOSE_NUMBER_STATUS.has(number.status)) {
      buckets.close.push(job);
      continue;
    }
    if (!tenantActiveSubscriber(bild, job.tenantId, kycMinLevel)) {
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

export function tenantNumbersForErase(
  bild: MandantUndNummern & MitBindungen & MitAnrufen,
  tenantId: string,
): { release: Nummernsatz[]; hold: { number: Nummernsatz; reason: string }[] } {
  const buckets: { release: Nummernsatz[]; hold: { number: Nummernsatz; reason: string }[] } = {
    release: [],
    hold: [],
  };
  for (const number of bild.numbers) {
    if (number.tenantId !== tenantId) continue;
    if (number.status !== NUMBER_STATUS.ACTIVE) continue;
    if (number.provider !== PROVIDER.TELNYX) continue;
    const busy = numberBusyReason(bild, number, { forTenantId: tenantId });
    if (busy) buckets.hold.push({ number: number, reason: busy });
    else buckets.release.push(number);
  }
  return buckets;
}

export function setContractEndCleanupPending(
  stand: MandantZustand,
  tenantId: string,
  { numberReleasePending }: { numberReleasePending?: boolean } = {},
): Mandant | null {
  const tenant = findTenant(stand, tenantId);
  if (!tenant) return null;
  if (numberReleasePending !== undefined) tenant.numberReleasePending = numberReleasePending;
  return tenant;
}

export function contractEndCleanupPending(
  stand: MandantZustand,
  tenantId: string,
): { numberReleasePending: boolean } {
  const tenant = findTenant(stand, tenantId);
  return { numberReleasePending: tenant?.numberReleasePending ?? false };
}

export function tenantsPendingContractEndCleanup(stand: MandantZustand): Mandant[] {
  return tenantsOf(stand).filter((tenant) => Boolean(tenant.numberReleasePending));
}

export function platformHoldEscalationCandidates(
  bild: MandantUndNummern & MitBindungen & MitAnrufen,
  { nowMs, maxAgeMs }: { nowMs: number; maxAgeMs: number },
): Nummernsatz[] {
  const candidates: Nummernsatz[] = [];
  for (const tenant of tenantsPendingContractEndCleanup(bild)) {
    if (!tenant.numberReleasePending) continue;
    const suspendedMs = Date.parse(tenant.suspendedAt ?? "");
    if (Number.isNaN(suspendedMs)) continue;
    if (nowMs - suspendedMs <= maxAgeMs) continue;
    const { hold } = tenantNumbersForErase(bild, tenant.id);
    for (const { number, reason } of hold)
      if (reason === NUMBER_HOLD_REASON.PLATFORM_IN_USE) candidates.push(number);
  }
  return candidates;
}

export function startnummer(
  e164: string,
  {
    tenantId,
    provider = DEFAULT_PROVIDER,
    country = DEFAULT_COUNTRY,
  }: { tenantId: string; provider?: string; country?: string },
): Nummernsatz | null {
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

export function numbersDueForMonthMeter(
  bild: MitNummern & MitJobs,
  { nowIso, tenantId = null, belege }: { nowIso: string; tenantId?: string | null; belege: readonly GebuchterMonat[] },
): Nummernsatz[] {
  const monthKey = spendMonthKeyOf(nowIso);
  if (!monthKey) return [];
  const ersatzZuAlt = ersatzZuAlterNummer(bild);
  const platzOf = (numberId: string): string => ersatzZuAlt.get(numberId) ?? numberId;
  const gebucht = new Set<string>();
  for (const beleg of belege) {
    if (spendMonthKeyOf(beleg.occurredAt) !== monthKey) continue;
    gebucht.add(platzOf(beleg.numberId));
  }
  const aktiv = bild.numbers.filter((number) => number.status === NUMBER_STATUS.ACTIVE);
  const ersetzteMitAktivemErsatz = new Set(
    aktiv.filter((number) => ersatzZuAlt.has(number.id)).map((number) => ersatzZuAlt.get(number.id)),
  );
  return aktiv.filter(
    (number) =>
      (tenantId === null || number.tenantId === tenantId) &&
      !gebucht.has(platzOf(number.id)) &&
      !ersetzteMitAktivemErsatz.has(number.id),
  );
}
