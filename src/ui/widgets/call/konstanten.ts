export const POLL_CONNECTING_MS = 3000;
export const POLL_INTERVAL_MS = 5000;
export const FALLBACK_TIMEOUT_MS = 15000;
export const RESULT_RETRY_MS = 3000;
export const MAX_RESULT_RETRIES = 5;
export const MAX_CONSECUTIVE_RPC_ERRORS = 3;

export const TOOL_GET_STATUS = "get_call_status";
export const TOOL_GET_CALL_RESULT = "get_call_result";
export const TOOL_CANCEL = "cancel_call";

export const METHOD_TOOLS_CALL = "tools/call";

export const EMDASH = "—";
export const I18N_ATTR = "data-i18n";

const TERMINAL_STATUSES: readonly string[] = ["completed", "failed", "cancelled"];

export function isTerminalStatus(status: unknown): boolean {
  return TERMINAL_STATUSES.some((terminal) => terminal === status);
}

export const FAILURE_REASON_LABELS: Readonly<Record<string, string>> = {
  "no-answer": "No answer",
  "busy": "Busy",
  "canceled": "Cancelled",
  "failed": "Failed",
  "not-placed": "Not placed",
  "unreachable": "Unreachable",
  "result-unknown": "Result unknown",
  "at-capacity": "At capacity",
  "max-duration-cap": "Duration limit",
  "budget-exhausted": "Budget used up",
};

export function eintrag<Wert>(tabelle: Readonly<Record<string, Wert>>, schluessel: unknown): Wert | undefined {
  return typeof schluessel === "string" && Object.hasOwn(tabelle, schluessel) ? tabelle[schluessel] : undefined;
}
