export const NUMBER_STATUS = Object.freeze({
  PROVISIONING: "provisioning",
  ACTIVE: "active",
  FAILED: "failed",
  RELEASED: "released",
});

export const NUMBER_DISPLAY_STATUS = Object.freeze({
  ACTIVE: "active",
  PROVISIONING: "provisioning",
  FAILED: "failed",
  NONE: "none",
});

export const PROVISIONING_JOB_STATUS = Object.freeze({
  QUEUED: "queued",
  DONE: "done",
  FAILED: "failed",
});

export interface GespeicherteNummer {
  id: string;
  tenantId: string;
  e164: string | null;
  status: string;
  provider: string | null;
  country: string | null;
  providerNumberId: string | null;
  providerAgentPhoneNumberId?: string | null;
  monthlyCostCents?: number;
  elInboundTrunkBelegtAt?: string;
  elInboundTrunkZugangFp?: string | null;
  kaufAufgegebenAt?: string;
}

export type NummerMitRufnummer = GespeicherteNummer & { e164: string };

export type RegistrierteNummer = Pick<NummerMitRufnummer, "id" | "e164"> & { providerAgentPhoneNumberId: string };

export interface Nummernauftrag {
  id: string;
  tenantId: string;
  numberId: string;
  kind: string;
  status: string;
  idempotencyKey: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
}

export interface BekannteNummer {
  anbieterId: string | null;
  e164: string | null;
  offeneNummerId: string | null;
}

export interface PlattformBindung {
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
