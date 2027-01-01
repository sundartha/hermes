import type { GespeicherterAnruf } from "../begriffe/eingang.ts";

export const DEDUP_WINDOW_MS = 180000;

type Anruf = Pick<GespeicherterAnruf, "direction" | "to" | "startedAt">;

function imFenster(call: Anruf, nowMs: number) {
  return Date.parse(call.startedAt) >= nowMs - DEDUP_WINDOW_MS;
}

export function findDuplicateOutboundCall<T extends Anruf>(
  activeCalls: T[] | null | undefined,
  { to, nowMs }: { to: string | null | undefined; nowMs: number },
): T | null {
  if (!Array.isArray(activeCalls) || typeof to !== "string" || to === "") return null;
  return activeCalls
    .filter((call) => call.direction === "outbound" && call.to === to && imFenster(call, nowMs))
    .reduce<T | null>((neuster, call) => (!neuster || call.startedAt >= neuster.startedAt ? call : neuster), null);
}
