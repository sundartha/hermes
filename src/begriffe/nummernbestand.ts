import { NUMBER_STATUS, type GespeicherteNummer, type Nummernauftrag, type PlattformBindung } from "./nummern.ts";
import { NUMBER_SWAP_JOB } from "./nummern-vergabe.ts";

export interface MitNummern { numbers: GespeicherteNummer[] }

export interface Freigabebild extends MitNummern {
  provisioningJobs: Nummernauftrag[];
  platformNumberUse: PlattformBindung[];
  calls: { status?: unknown; from?: unknown; to?: unknown }[];
}

export interface Freigabespeicher {
  freigabeBild: (tenantId: string) => Promise<Freigabebild>;
  nummerBelegt: (e164: string | null) => Promise<boolean>;
  nummerFreigeben: (nummer: Pick<GespeicherteNummer, "id" | "tenantId" | "e164">) => Promise<GespeicherteNummer | null>;
}

type TauschJob = Pick<Nummernauftrag, "kind" | "numberId" | "idempotencyKey">;

const SWAP_KEY_PREFIX = "tausch_";
export const swapKey = (oldNumberId: string): string => `${SWAP_KEY_PREFIX}${oldNumberId}`;

export function ersatzZuAlterNummer(state: { provisioningJobs?: TauschJob[] }): Map<string, string> {
  const paare = new Map<string, string>();
  for (const job of state.provisioningJobs ?? [])
    if (job.kind === NUMBER_SWAP_JOB) paare.set(job.numberId, job.idempotencyKey.slice(SWAP_KEY_PREFIX.length));
  return paare;
}

export function findNumber(bild: MitNummern, id: string): GespeicherteNummer | null {
  return bild.numbers.find((number) => number.id === id) ?? null;
}

function occupiesCapacity(number: GespeicherteNummer): boolean {
  return number.status !== NUMBER_STATUS.RELEASED && number.status !== NUMBER_STATUS.FAILED;
}

export function liveNumbers(bild: MitNummern, tenantId: string): GespeicherteNummer[] {
  return bild.numbers.filter((number) => occupiesCapacity(number) && number.tenantId === tenantId);
}

export function tenantHasLiveNumber(bild: MitNummern, tenantId: string): boolean {
  return liveNumbers(bild, tenantId).length > 0;
}
