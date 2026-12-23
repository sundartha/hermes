import { platformHoldEscalationCandidates } from "./nummern.ts";

export function holdKandidaten(
  state: Parameters<typeof platformHoldEscalationCandidates>[0],
  { nowMs, maxAgeMs }: { nowMs: number; maxAgeMs: number },
): ReturnType<typeof platformHoldEscalationCandidates> {
  return platformHoldEscalationCandidates(state, { nowMs, maxAgeMs });
}
