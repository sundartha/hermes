import { MS_PER_SECOND } from "../utils/timer.ts";

interface AnrufZeiten {
  answeredAt?: string | null | undefined;
  startedAt?: string | null | undefined;
  maxDurationS?: number | null | undefined;
  elNachlaufStartedAt?: string | null | undefined;
}

export function callStartAnchorMs(call: AnrufZeiten): number {
  return Date.parse(call.answeredAt ?? call.startedAt ?? "");
}

export function callLimitMs(call: AnrufZeiten, defaultMaxDurationS: number): number {
  const eigene = call.maxDurationS ?? 0;
  const sekunden = eigene > 0 ? eigene : defaultMaxDurationS;
  return sekunden * MS_PER_SECOND;
}

export function remainingMaxDurationMs(
  call: AnrufZeiten,
  nowMs: number,
  defaultMaxDurationS: number,
): number {
  const anchor = callStartAnchorMs(call);
  if (Number.isNaN(anchor)) return 0;
  return Math.max(0, callLimitMs(call, defaultMaxDurationS) - (nowMs - anchor));
}

export function classifyCallTime(call: AnrufZeiten, nowMs: number, defaultMaxDurationS: number): { remaining: number; expired: boolean } {
  const remaining = remainingMaxDurationMs(call, nowMs, defaultMaxDurationS);
  return { remaining, expired: remaining <= 0 };
}

export function cappedEndedAtMs(
  call: AnrufZeiten,
  nowMs: number,
  defaultMaxDurationS: number,
): number {
  const anchor = callStartAnchorMs(call);
  if (Number.isNaN(anchor)) return 0;
  return Math.min(nowMs, anchor + callLimitMs(call, defaultMaxDurationS));
}

export function carrierEndMsOf(call: AnrufZeiten, nowMs: number): number {
  const nachlaufStartIso = call.elNachlaufStartedAt;
  if (!nachlaufStartIso) return nowMs;
  return Math.min(nowMs, Date.parse(nachlaufStartIso));
}

export const TELNYX_AUSGEHEND_OBERGRENZE_S = 7200;
export const TELNYX_EINGEHEND_OBERGRENZE_MAX_S = 14400;

interface AnrufRichtung extends AnrufZeiten {
  direction?: string | undefined;
}

export function obergrenzeS(call: AnrufRichtung, defaultMaxDurationS: number): number {
  if (call.direction === "outbound") return TELNYX_AUSGEHEND_OBERGRENZE_S;
  return Math.min(callLimitMs(call, defaultMaxDurationS) / MS_PER_SECOND, TELNYX_EINGEHEND_OBERGRENZE_MAX_S);
}
