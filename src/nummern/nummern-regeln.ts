import {
  ANRUF_AKTIV,
  BOOTSTRAP_TENANT_ID,
  NUMBER_DISPLAY_STATUS,
  NUMBER_HOLD_REASON,
  NUMBER_STATUS,
  NUMBER_SWAP_JOB,
  PROVIDER,
  ersatzZuAlterNummer,
  findNumber,
  hatKaufbareVorwahl,
  swapKey,
  tenantMayRequestNumber,
  type Freigabebild,
  type GespeicherteNummer,
  type Mandant,
  type MitNummern,
  type Nummernauftrag,
  type PlattformBindung,
} from "../begriffe/eingang.ts";

export interface MitKunden { tenants: Mandant[] }
interface MitJobs { provisioningJobs: Nummernauftrag[] }
type MitBindungen = Pick<Freigabebild, "platformNumberUse">;
type MitAnrufen = Pick<Freigabebild, "calls">;

export type Nummernbild = MitNummern & MitJobs;
export type Kaufbild = Nummernbild & MitKunden;

type Kennung = string | null | undefined;

export const findTenant = (bild: MitKunden, tenantId: string): Mandant | null =>
  bild.tenants.find(({ id }) => id === tenantId) ?? null;

export function findActiveNumber(bild: Nummernbild, tenantId: string): GespeicherteNummer | null {
  const aktiv = (number: GespeicherteNummer) => number.tenantId === tenantId && number.status === NUMBER_STATUS.ACTIVE;
  const ersatzNummern: ReadonlyMap<string | undefined, string> = ersatzZuAlterNummer(bild);
  const ersatz = bild.numbers.find(
    (number: GespeicherteNummer | null | undefined) => ersatzNummern.has(number?.id) && number != null && aktiv(number),
  );
  return ersatz ?? bild.numbers.find(aktiv) ?? null;
}

export function activeNumberFor(bild: Nummernbild, tenantId: string): string | null {
  const hit = findActiveNumber(bild, tenantId);
  return hit ? hit.e164 : "";
}

export function numberStatusFor(bild: MitNummern, tenantId: string): string {
  const own = bild.numbers.filter((number) => number.tenantId === tenantId);
  if (own.some((number) => number.status === NUMBER_STATUS.ACTIVE)) return NUMBER_DISPLAY_STATUS.ACTIVE;
  if (own.some((number) => number.status === NUMBER_STATUS.PROVISIONING)) return NUMBER_DISPLAY_STATUS.PROVISIONING;
  if (own.some((number) => number.status === NUMBER_STATUS.FAILED)) return NUMBER_DISPLAY_STATUS.FAILED;
  return NUMBER_DISPLAY_STATUS.NONE;
}

function findSwapTrace(bild: MitJobs, oldNumberId: string): Nummernauftrag | undefined {
  return bild.provisioningJobs.find(
    (job) => job.kind === NUMBER_SWAP_JOB && job.idempotencyKey === swapKey(oldNumberId),
  );
}

function replacementNumberFor(bild: MitJobs & MitNummern, oldNumberId: string): GespeicherteNummer | null {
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

function isPlatformNumber(bild: MitNummern & MitBindungen, number: GespeicherteNummer): boolean {
  if (number.tenantId === BOOTSTRAP_TENANT_ID) return true;
  return platformNumberBindings(bild, number.e164).length > 0;
}

function isSwapCandidate(bild: MitKunden & MitNummern & MitJobs & MitBindungen, number: GespeicherteNummer): boolean {
  if (number.status !== NUMBER_STATUS.ACTIVE || !number.e164 || !number.providerNumberId) return false;
  if (hatKaufbareVorwahl(number.e164) || isPlatformNumber(bild, number)) return false;
  if (!tenantMayRequestNumber(findTenant(bild, number.tenantId))) return false;
  return replacementNumberFor(bild, number.id) !== null || !hasActiveBuyableNumber(bild, number.tenantId);
}

export function nummerntauschKandidaten(bild: MitKunden & MitNummern & MitJobs & MitBindungen): GespeicherteNummer[] {
  return bild.numbers.filter((number) => isSwapCandidate(bild, number));
}

function isOpenBinding(binding: PlattformBindung): boolean {
  return binding.releasedAt === null;
}

function platformNumberBindings(bild: MitBindungen, e164: Kennung): PlattformBindung[] {
  if (!e164) return [];
  return bild.platformNumberUse.filter((binding) => binding.e164 === e164 && isOpenBinding(binding));
}

function bindingBelongsTo(binding: PlattformBindung, tenantId: string): boolean {
  return binding.tenantId === tenantId;
}

function activeCallOnNumber(bild: MitAnrufen, e164: Kennung): boolean {
  return (
    Boolean(e164) &&
    bild.calls.some((call) => call.status === ANRUF_AKTIV && (call.from === e164 || call.to === e164))
  );
}

export function numberBusyReason(
  bild: MitBindungen & MitAnrufen,
  number: GespeicherteNummer,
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

export function tenantNumbersForErase(
  bild: MitNummern & MitBindungen & MitAnrufen,
  tenantId: string,
): { release: GespeicherteNummer[]; hold: { number: GespeicherteNummer; reason: string }[] } {
  const buckets: { release: GespeicherteNummer[]; hold: { number: GespeicherteNummer; reason: string }[] } = {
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

export function platformHoldEscalationCandidates(
  bild: MitKunden & MitNummern & MitBindungen & MitAnrufen,
  { nowMs, maxAgeMs }: { nowMs: number; maxAgeMs: number },
): GespeicherteNummer[] {
  const candidates: GespeicherteNummer[] = [];
  for (const tenant of bild.tenants) {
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
