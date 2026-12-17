import { MS_PER_SECOND } from "./utils/timer.ts";
import { MAX_CALL_DURATION_CAP_S } from "./begriffe/anrufe.ts";

interface AnrufDauer {
  maxDurationS?: number;
}

export function callMaxDurationMs(call: AnrufDauer, defaultMaxDurationS: number): number {
  const eigeneS = call.maxDurationS;
  if (!eigeneS) return defaultMaxDurationS * MS_PER_SECOND;
  return eigeneS * MS_PER_SECOND;
}

export const maxDurationSOf = (call: AnrufDauer): number => callMaxDurationMs(call, MAX_CALL_DURATION_CAP_S) / MS_PER_SECOND;
