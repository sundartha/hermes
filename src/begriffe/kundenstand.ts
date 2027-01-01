import { KUNDENZUSTAND } from "./abrechnung.ts";
import { KYC_ORDER, TENANT_STATUS, type GespeicherterKunde, type KycStufe } from "./mandant.ts";

type Kundenstand<F extends keyof GespeicherterKunde> = Partial<Pick<GespeicherterKunde, F>> | null | undefined;

export function kycReached(kunde: Kundenstand<"kycLevel">, minLevel: KycStufe): boolean {
  if (kunde?.kycLevel == null) return false;
  return KYC_ORDER.indexOf(kunde.kycLevel) >= KYC_ORDER.indexOf(minLevel);
}

export function tenantActiveSubscriber(kunde: Kundenstand<"status" | "kycLevel">, minLevel: KycStufe): boolean {
  return kunde?.status === TENANT_STATUS.ACTIVE && kycReached(kunde, minLevel);
}

export function tenantInactive(kunde: Kundenstand<"status">): boolean {
  return !!kunde && kunde.status !== TENANT_STATUS.ACTIVE;
}

export function tenantMayRequestNumber(kunde: Kundenstand<"status" | "suspendedAt" | "stripeAboZustand">): boolean {
  if (!kunde) return false;
  if (kunde.status === TENANT_STATUS.ACTIVE) return true;
  if (kunde.status === TENANT_STATUS.CLOSED) return false;
  if (kunde.suspendedAt) return false;
  return kunde.stripeAboZustand === KUNDENZUSTAND.AKTIV;
}
