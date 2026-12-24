import { WIDERRUF_PREFILL_URL, WIDERRUF_UNDO_URL, WIDERRUF_URL } from "./routes.js";

export const WIDERRUF_LABEL = Object.freeze({ de: "Vertrag widerrufen", en: "Withdraw from contract" });
export const WIDERRUF_SUBMIT_LABEL = Object.freeze({ de: "Widerruf bestätigen", en: "Confirm withdrawal" });

const DEADLINE_MS = 30_000;
const PREFILL_DEADLINE_MS = 5_000;
const HTTP_OK = 200;
const REJECTION_ADVICE = Object.freeze({
  400: "widerrufCheckInput",
  429: "widerrufTryLater",
  503: "widerrufTryLater",
});
const UNDO_OUTCOMES = Object.freeze({ 200: "undone", 400: "invalid", 404: "invalid", 409: "ended" });

async function postForm(url, fields) {
  const abort = new AbortController();
  const deadline = setTimeout(() => abort.abort(), DEADLINE_MS);
  try {
    const response = await fetch(url, { method: "POST", body: new URLSearchParams(fields), signal: abort.signal });
    const body = response.status === HTTP_OK ? await response.json() : null;
    return { status: response.status, body };
  } catch {
    return { status: null, body: null };
  } finally {
    clearTimeout(deadline);
  }
}

export async function sendWiderruf(fields) {
  const { status, body } = await postForm(WIDERRUF_URL, fields);
  const receivedAt = body?.receivedAt;
  if (typeof receivedAt === "string" && receivedAt) {
    return { kind: "received", receivedAt, confirmationSent: body.confirmationSent === true };
  }
  const advice = REJECTION_ADVICE[status];
  return advice ? { kind: "rejected", advice } : { kind: "unclear" };
}

export async function sendWiderrufUndo(schluessel) {
  const { status } = await postForm(WIDERRUF_UNDO_URL, { schluessel });
  return UNDO_OUTCOMES[status] ?? "unavailable";
}

export async function fetchWiderrufPrefill() {
  const abort = new AbortController();
  const deadline = setTimeout(() => abort.abort(), PREFILL_DEADLINE_MS);
  try {
    const response = await fetch(WIDERRUF_PREFILL_URL, { credentials: "include", signal: abort.signal });
    return response.status === HTTP_OK ? await response.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(deadline);
  }
}
