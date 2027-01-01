export const CONSULT_STATUS = Object.freeze({
  OPEN: "open",
  ANSWERED: "answered",
  EXPIRED: "expired",
  TIMED_OUT: "timed_out",
});

export interface GespeicherteRueckfrage {
  id: string;
  seq: number;
  questions: string[];
  status: (typeof CONSULT_STATUS)[keyof typeof CONSULT_STATUS];
  askedAt: string;
  answeredAt: string | null;
  answeredFacts: number;
  answeredFactsFrom: number;
  askDeliveredAt?: string;
  ackedAt?: string;
  deliveredAt?: string;
  openingAwaitedAt?: string;
  timeoutReason?: string;
}

export const CONSULT_WAIT = Object.freeze({
  NONE: "none",
  TIMED_OUT: "timed_out",
});

export const CONSULT_ANSWER = Object.freeze({
  ACCEPTED: "accepted",
  UNKNOWN_EVENT: "unknown_event",
  ALREADY_ANSWERED: "already_answered",
  CALL_ENDED: "call_ended",
  DEADLINE_PASSED: "deadline_passed",
});

export const CONSULT_TIMEOUT_REASON = Object.freeze({
  NOT_DELIVERED: "not_delivered",
  NOT_ACKED: "not_acked",
  TIMEOUT: "timeout",
});

export const CONSULT_ANSWER_MODE = Object.freeze({ WORKING: "working", FINAL: "final" });

export function istKlingelRueckfrage(consult: { askedAt: string }, grenzeMs: number): boolean {
  return Date.parse(consult.askedAt) < grenzeMs;
}

const KENNUNG_ANFANG = "c";
const KENNUNG_MUSTER = /^c\d+$/;

export const rueckfrageKennung = (seq: number): string => `${KENNUNG_ANFANG}${String(seq)}`;

export function isConsultEventId(eventId: unknown): boolean {
  return typeof eventId === "string" && KENNUNG_MUSTER.test(eventId);
}

function folgeNummer(kennung: string | null | undefined): number | null {
  return typeof kennung === "string" && isConsultEventId(kennung) ? Number(kennung.slice(KENNUNG_ANFANG.length)) : null;
}

export function offeneRueckfrage(
  rueckfragen: GespeicherteRueckfrage[] | null,
  nachKennung: string | null | undefined,
): GespeicherteRueckfrage | null {
  if (!Array.isArray(rueckfragen)) return null;
  const nachSeq = folgeNummer(nachKennung);
  return (
    rueckfragen.find(({ status, seq }) => status === CONSULT_STATUS.OPEN && (nachSeq === null || seq > nachSeq)) ?? null
  );
}

export function isInCallConsult(call: { answeredAt: string | null }, consult: { askedAt: string }): boolean {
  return Date.parse(consult.askedAt) >= Date.parse(call.answeredAt ?? "");
}

interface AnrufMitRueckfragen {
  answeredAt: string | null;
  consults: GespeicherteRueckfrage[] | null;
}

export function hasOpenInCallConsult(call: AnrufMitRueckfragen): boolean {
  if (!Array.isArray(call.consults)) return false;
  return call.consults.some((consult) => consult.status === CONSULT_STATUS.OPEN && isInCallConsult(call, consult));
}

export function rueckfrageInFrist({ askedAt }: { askedAt: string }, { nowMs, fristMs }: { nowMs: number; fristMs: number }): boolean {
  return Number.isFinite(fristMs) && nowMs - Date.parse(askedAt) < fristMs;
}

export const verfalleneRueckfrage = (rueckfrage: GespeicherteRueckfrage): GespeicherteRueckfrage =>
  rueckfrage.status === CONSULT_STATUS.OPEN ? { ...rueckfrage, status: CONSULT_STATUS.EXPIRED } : rueckfrage;

export const istZustellbareKlingelAntwort = (rueckfrage: GespeicherteRueckfrage, grenzeMs: number): boolean =>
  istKlingelRueckfrage(rueckfrage, grenzeMs) &&
  Date.parse(rueckfrage.answeredAt ?? "") >= grenzeMs &&
  rueckfrage.answeredFacts > 0 &&
  !rueckfrage.deliveredAt;

export const istWartbareKlingelRueckfrage = (rueckfrage: GespeicherteRueckfrage, grenzeMs: number): boolean =>
  istKlingelRueckfrage(rueckfrage, grenzeMs) && rueckfrage.status === CONSULT_STATUS.OPEN && !rueckfrage.openingAwaitedAt;
