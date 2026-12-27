import {
  HTTP_CONFLICT,
  HTTP_REQUEST_TIMEOUT,
  HTTP_SERVER_ERROR,
  HTTP_TOO_MANY_REQUESTS,
} from "../../utils/eingang.ts";

const RETRYABLE_STATUS: readonly number[] = Object.freeze([
  HTTP_REQUEST_TIMEOUT,
  HTTP_CONFLICT,
  HTTP_TOO_MANY_REQUESTS,
]);
const TRANSIENT_CODES: readonly unknown[] = Object.freeze([
  "ERR_STREAM_PREMATURE_CLOSE",
  "UND_ERR_SOCKET",
  "ECONNRESET",
  "ETIMEDOUT",
  "ECONNREFUSED",
  "EPIPE",
]);
const PREMATURE_CLOSE_MESSAGE = "Premature close";

function lies(wert: unknown, schluessel: string): unknown {
  if ((typeof wert === "object" && wert !== null) || typeof wert === "function") return Reflect.get(wert, schluessel);
  return undefined;
}

export function makeTransientClassifier(isProviderConnectionError: (err: unknown) => boolean = () => false) {
  return function isTransient(err: unknown): boolean {
    if (!err) return false;
    if (isProviderConnectionError(err)) return true;
    const status: unknown = lies(err, "status");
    if (typeof status === "number") return RETRYABLE_STATUS.includes(status) || status >= HTTP_SERVER_ERROR;
    const code: unknown = lies(err, "code");
    if (code && TRANSIENT_CODES.includes(code)) return true;
    if (lies(err, "message") === PREMATURE_CLOSE_MESSAGE) return true;
    const cause: unknown = lies(err, "cause");
    if (cause && cause !== err) return isTransient(cause);
    return false;
  };
}
