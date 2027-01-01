import type { GespeicherterAnruf } from "../begriffe/eingang.ts";

type Anrufbein = Pick<GespeicherterAnruf, "twilioSid" | "callControlId" | "sipCallId">;

export function legRefOfCall(call: Anrufbein): string | null {
  return [call.twilioSid, call.callControlId, call.sipCallId].find(Boolean) ?? null;
}
