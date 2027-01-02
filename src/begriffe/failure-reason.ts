import {
  HTTP_BAD_REQUEST,
  HTTP_REQUEST_TIMEOUT,
  HTTP_SERVER_ERROR,
  HTTP_STATUS_MAX,
  HTTP_TOO_MANY_REQUESTS,
} from "../utils/eingang.ts";

const COMPLETED_STATUS = "completed";
export const CANCELED = "canceled";
const SELF_DESCRIBING_FAILURES = ["no-answer", "busy", CANCELED];
const GENERIC_FAILURE_STATUS = "failed";
const DETAIL_SEPARATOR = ":";
const DETAIL_TAIL = /:[\s\S]*/;

type Zahlenwert = string | number | null | undefined;
type Diagnose = { sipHangupCause?: Zahlenwert; hangupCause?: unknown } | null | undefined;

export function callFailureReason({ status, diagnostics }: { status?: string | null; diagnostics?: Diagnose } = {}): string | null {
  if (!status || status === COMPLETED_STATUS) return null;
  if (SELF_DESCRIBING_FAILURES.includes(status)) return status;
  if (status === GENERIC_FAILURE_STATUS) return genericFailureReason(diagnostics);
  return status;
}

function genericFailureReason(diagnostics: Diagnose): string {
  const rawCause = diagnostics?.sipHangupCause;
  const sip = statusNumber(rawCause, SIP_STATUS_MAX);
  const capacity = hasChannelLimit(diagnostics?.hangupCause);
  if (sip !== null) return reasonOf(sipBase(sip, capacity), detailOf(SOURCE_INVITE, sip));
  if (capacity) return reasonOf(AT_CAPACITY, SOURCE_INVITE);
  return rawCause ? `${GENERIC_FAILURE_STATUS}${DETAIL_SEPARATOR}${String(rawCause)}` : GENERIC_FAILURE_STATUS;
}

export function failureReasonBase(reason: string | null | undefined): string | null {
  return reason ? reason.replace(DETAIL_TAIL, "") : null;
}

export function meldetAlsNichtGestartet(reason: string | null | undefined): boolean {
  const base = failureReasonBase(reason);
  return base === NOT_PLACED || base === AT_CAPACITY;
}

export function reasonWithoutCarrier(reason: string | null | undefined): string | null {
  return reason ? reason.replace(CARRIER_CODE_IN_REASON_SUFFIX, "") : null;
}

export const NOT_PLACED = "not-placed";
export const UNREACHABLE = "unreachable";
export const RESULT_UNKNOWN = "result-unknown";
export const AT_CAPACITY = "at-capacity";

export const CONTENT_GUARDRAIL = "content-guardrail";
export const PROVIDER_ERROR = "provider-error";
export const CAP_FAILURE_REASON = "max-duration-cap";
export const BUDGET_FAILURE_REASON = "budget-exhausted";

const GUARDRAIL_MARK = /guardrail/i;
const PROVIDER_FAILED_STATUS = "failed";

interface AnbieterGespraech {
  status?: unknown;
  metadata?: { call_duration_secs?: unknown; termination_reason?: unknown } | null;
}

const angenommen = (dauer: unknown): boolean => Number.isFinite(dauer) && Number(dauer) > 0;

const nennt = (grund: unknown): boolean => GUARDRAIL_MARK.test(String(grund));

export function anbieterAbbruchGrund(conversation: AnbieterGespraech): string | null {
  const dauer = conversation.metadata?.call_duration_secs;
  const endgrund = conversation.metadata?.termination_reason;
  const status = conversation.status;
  if (!angenommen(dauer)) return null;
  if (nennt(endgrund)) return CONTENT_GUARDRAIL;
  return status === PROVIDER_FAILED_STATUS ? PROVIDER_ERROR : null;
}

export const FAILURE_REASON_BASE_TOKENS = Object.freeze([
  ...SELF_DESCRIBING_FAILURES,
  GENERIC_FAILURE_STATUS,
  NOT_PLACED,
  UNREACHABLE,
  RESULT_UNKNOWN,
  AT_CAPACITY,
]);

export const GRUENDE_NACH_ABHEBEN = Object.freeze([
  ...FAILURE_REASON_BASE_TOKENS,
  PROVIDER_ERROR,
  CONTENT_GUARDRAIL,
  CAP_FAILURE_REASON,
  BUDGET_FAILURE_REASON,
]);

const SOURCE_START = "start";
const SOURCE_INVITE = "invite";
const SOURCE_PROVIDER = "provider";
const SOURCE_POLL = "poll";
const SOURCE_QUEUE = "queue";
const POLL_TIMEOUT_DETAIL = "timeout";

const SIP_UNAUTHORIZED = 401;
const SIP_FORBIDDEN = 403;
const SIP_PROXY_AUTH_REQUIRED = 407;
const SIP_NOT_FOUND = 404;
const SIP_TEMPORARILY_UNAVAILABLE = 480;
const SIP_BUSY_HERE = 486;
const SIP_DECLINE = 603;
const SIP_SERVER_ERROR_MIN = 500;
const SIP_GLOBAL_FAILURE_MIN = 600;
const SIP_STATUS_MAX = 699;

const NOT_PLACED_SIP_STATUS = Object.freeze([SIP_UNAUTHORIZED, SIP_FORBIDDEN, SIP_PROXY_AUTH_REQUIRED]);
const UNREACHABLE_SIP_STATUS = Object.freeze([
  SIP_NOT_FOUND,
  SIP_TEMPORARILY_UNAVAILABLE,
  SIP_BUSY_HERE,
  SIP_DECLINE,
]);

const SIP_STATUS_IN_REASON = /sip status:\s*(\d{3})/i;
const CARRIER_CODE_IN_REASON = /\bD\d{2}\b/;
const CARRIER_CODE_IN_REASON_SUFFIX = /-D\d{2}$/;
const CHANNEL_LIMIT_MARK = /channel[ _-]limit/i;

const hasChannelLimit = (text: unknown): boolean => typeof text === "string" && CHANNEL_LIMIT_MARK.test(text);

const detailOf = (source: string, code: Zahlenwert, carrier?: Zahlenwert): string => [source, code, carrier].filter(Boolean).join("-");
const reasonOf = (base: string, detail: string): string => `${base}${DETAIL_SEPARATOR}${detail}`;

function statusNumber(value: unknown, max: number): number | null {
  const zahl = typeof value === "number" ? value : Number.parseInt(typeof value === "string" ? value : "", 10);
  return Number.isInteger(zahl) && zahl >= HTTP_BAD_REQUEST && zahl <= max ? zahl : null;
}

const START_NO_STATUS_DETAIL = "no-status";
const START_REJECTED_DETAIL = "rejected";

export function startRejectionReason(providerStatus: Zahlenwert): string {
  const code = statusNumber(providerStatus, HTTP_STATUS_MAX);
  if (code === null) return reasonOf(RESULT_UNKNOWN, detailOf(SOURCE_START, START_NO_STATUS_DETAIL));
  return reasonOf(startBase(code), detailOf(SOURCE_START, code));
}

function startBase(code: number): string {
  if (code === HTTP_TOO_MANY_REQUESTS) return AT_CAPACITY;
  return code >= HTTP_SERVER_ERROR ? RESULT_UNKNOWN : NOT_PLACED;
}

export function elevenLabsAuftragGrund({ status, success }: { status: Zahlenwert; success?: unknown }): string {
  if (success === false) return reasonOf(NOT_PLACED, detailOf(SOURCE_START, START_REJECTED_DETAIL));
  if (status === HTTP_REQUEST_TIMEOUT) return reasonOf(RESULT_UNKNOWN, detailOf(SOURCE_START, status));
  return startRejectionReason(status);
}

export function providerErrorReason(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const gemeldet: unknown = Reflect.get(error, "reason");
  const code: unknown = Reflect.get(error, "code");
  const reason = typeof gemeldet === "string" ? gemeldet : "";
  const sip = statusNumber(SIP_STATUS_IN_REASON.exec(reason)?.[1], SIP_STATUS_MAX);
  const carrier = CARRIER_CODE_IN_REASON.exec(reason)?.[0] ?? null;
  if (sip === null)
    return reasonOf(RESULT_UNKNOWN, detailOf(SOURCE_PROVIDER, statusNumber(code, HTTP_STATUS_MAX)));
  return reasonOf(sipBase(sip, hasChannelLimit(reason)), detailOf(SOURCE_INVITE, sip, carrier));
}

function sipBase(sip: number, capacity: boolean): string {
  const base = sipFaultBase(sip);
  return capacity && base === NOT_PLACED ? AT_CAPACITY : base;
}

function sipFaultBase(sip: number): string {
  if (UNREACHABLE_SIP_STATUS.includes(sip)) return UNREACHABLE;
  if (NOT_PLACED_SIP_STATUS.includes(sip)) return NOT_PLACED;
  if (sip >= SIP_SERVER_ERROR_MIN && sip < SIP_GLOBAL_FAILURE_MIN) return NOT_PLACED;
  return RESULT_UNKNOWN;
}

export const BUSY_INVITE_REASON = reasonOf(UNREACHABLE, detailOf(SOURCE_INVITE, SIP_BUSY_HERE));

export function busyAware(reason: string | null): string | null {
  return reasonWithoutCarrier(reason) === BUSY_INVITE_REASON ? "busy" : reason;
}

const URSACHE_ABHEBEN_FEHLT = "normal_clearing";
const URSACHE_BESETZT = "user_busy";
const URSACHEN_KEINE_ANTWORT: readonly string[] = Object.freeze(["no_answer", "timeout", "originator_cancel"]);

interface Leitungsende {
  abgehoben: boolean;
  hangupCause?: string | undefined;
  sipHangupCause?: string | undefined;
}

interface LeitungsendeAusgang {
  endstatus: "completed" | "failed";
  fehlergrund: string | null;
}

function statusOhneAbheben(ursache = ""): string {
  if (ursache === URSACHE_BESETZT) return "busy";
  return URSACHEN_KEINE_ANTWORT.includes(ursache) ? "no-answer" : GENERIC_FAILURE_STATUS;
}

export function leitungsendeAusgang({ abgehoben, hangupCause, sipHangupCause }: Leitungsende): LeitungsendeAusgang | null {
  if (abgehoben) return { endstatus: COMPLETED_STATUS, fehlergrund: null };
  if (hangupCause === URSACHE_ABHEBEN_FEHLT) return null;
  return { endstatus: GENERIC_FAILURE_STATUS, fehlergrund: busyAware(callFailureReason({ status: statusOhneAbheben(hangupCause), diagnostics: { hangupCause, sipHangupCause } })) };
}

const ANRUFSTART_FEHLER = Object.freeze(["busy", "no-answer"]);

export function anrufstartFehlerGrund({
  failureReason,
  sipStatus,
  fehlertext,
}: { failureReason?: string | undefined; sipStatus?: Zahlenwert; fehlertext?: string | undefined }): string {
  const status = failureReason && ANRUFSTART_FEHLER.includes(failureReason) ? failureReason : GENERIC_FAILURE_STATUS;
  const diagnostics = { sipHangupCause: statusNumber(sipStatus, SIP_STATUS_MAX), hangupCause: fehlertext };
  return busyAware(callFailureReason({ status, diagnostics })) ?? GENERIC_FAILURE_STATUS;
}

export const POLL_TIMEOUT_REASON = reasonOf(RESULT_UNKNOWN, detailOf(SOURCE_POLL, POLL_TIMEOUT_DETAIL));

export const START_UNKLAR_REASON = reasonOf(RESULT_UNKNOWN, detailOf(SOURCE_START, "unclear"));

export const WARTEFRIST_REASON = reasonOf(AT_CAPACITY, detailOf(SOURCE_QUEUE, POLL_TIMEOUT_DETAIL));

export function pollProviderErrorReason(providerStatus: Zahlenwert): string {
  return reasonOf(RESULT_UNKNOWN, detailOf(SOURCE_POLL, SOURCE_PROVIDER, statusNumber(providerStatus, HTTP_STATUS_MAX)));
}
