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
export const METHOD_TOOL_RESULT = "ui/notifications/tool-result";
export const UI_READY_FLAG = "__hermesUiReady";
export const UI_READY_EVENT = "hermes:ui-ready";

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

export const STATE_LABELS: Readonly<Record<string, string>> = {
  "done_confirmed": "Done, confirmed by the other side",
  "unconfirmed": "Unconfirmed: nothing was confirmed",
  "not_done": "Not done",
};

export const NOT_DONE_LABELS: Readonly<Record<string, string>> = {
  "menu-only": "Not done: only an automated menu was reached",
  "mailbox": "Not done: only a voicemail box was reached",
  "no-answer": "Not done: nobody answered",
  "declined": "Not done: the other side declined",
};

export const NEXT_STEP_KEYS: Readonly<Record<string, string>> = { appointment: "Appointment", callback: "Callback", task: "Task" };

export function eintrag<Wert>(tabelle: Readonly<Record<string, Wert>>, schluessel: unknown): Wert | undefined {
  return typeof schluessel === "string" && Object.hasOwn(tabelle, schluessel) ? tabelle[schluessel] : undefined;
}
