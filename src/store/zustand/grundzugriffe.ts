import type { GespeicherterAnruf, Mandant } from "../../begriffe/eingang.ts";

export type AnrufRef = Pick<GespeicherterAnruf, "id" | "twilioSid">;

export interface MandantZustand {
  tenants: Mandant[];
}

export const tenantsOf = <T>(state: { tenants?: T[] }): T[] => state.tenants ?? [];

export function findTenant(state: MandantZustand, id: string): Mandant | null {
  return tenantsOf(state).find((tenant) => tenant.id === id) ?? null;
}

export function getCall<T extends AnrufRef>(state: { calls: T[] }, id: string): T | null {
  return state.calls.find((call) => call.id === id || call.twilioSid === id) ?? null;
}
