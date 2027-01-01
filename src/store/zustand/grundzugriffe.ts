import type { GespeicherterAnruf } from "../../begriffe/eingang.ts";

export interface MandantRef {
  id: string;
  idpSubject?: string | null;
}

export type AnrufRef = Pick<GespeicherterAnruf, "id" | "twilioSid">;

export const tenantsOf = <T>(state: { tenants?: T[] }): T[] => state.tenants ?? [];

export function getCall<T extends AnrufRef>(state: { calls: T[] }, id: string): T | null {
  return state.calls.find((call) => call.id === id || call.twilioSid === id) ?? null;
}
