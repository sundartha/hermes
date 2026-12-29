import { REQUEST_NUMBER_REASON } from "../begriffe/eingang.ts";
import type { Ergebnis } from "../utils/eingang.ts";

interface Grund {
  reason?: string;
}

export type Provisionsergebnis = Ergebnis<Grund, string | Grund>;

export const PROVISION_REASON = Object.freeze({
  QUEUED: "queued",
  REDRIVE: "redrive",
  DRY_RUN: "dry_run",
  ALREADY_PROVISIONED: "already_provisioned",
  TENANT_CAP: REQUEST_NUMBER_REASON.TENANT_CAP,
  PERSIST_ERROR: "persist_error",
});

const CLEARING_REASONS: ReadonlySet<string | undefined> = Object.freeze(
  new Set([
    PROVISION_REASON.QUEUED,
    PROVISION_REASON.REDRIVE,
    PROVISION_REASON.DRY_RUN,
    PROVISION_REASON.ALREADY_PROVISIONED,
  ]),
);

export function provisionReason(result: Provisionsergebnis | null | undefined): string | undefined {
  if (result?.ok) return result.wert.reason;
  const grund = result?.fehler;
  return typeof grund === "string" ? grund : grund?.reason;
}

export function provisionCleared(result: Provisionsergebnis | null | undefined): boolean {
  return CLEARING_REASONS.has(provisionReason(result));
}

export function provisionWiederholen(result: Provisionsergebnis | null | undefined): boolean {
  return provisionReason(result) === PROVISION_REASON.PERSIST_ERROR;
}

export function provisionAuditDetail(result: Provisionsergebnis | null | undefined): string {
  const grund = provisionReason(result);
  if (!grund) return "provision=none";
  return provisionCleared(result) ? `provision=${grund}` : `provision=withheld:${grund}`;
}
