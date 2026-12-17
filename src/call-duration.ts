import { MS_PER_SECOND } from "./utils/timer.ts";

interface AnrufDauer {
  maxDurationS?: number;
}

export function callMaxDurationMs(call: AnrufDauer, defaultMaxDurationS: number): number {
  const eigeneS = call.maxDurationS;
  if (!eigeneS) return defaultMaxDurationS * MS_PER_SECOND;
  return eigeneS * MS_PER_SECOND;
}
