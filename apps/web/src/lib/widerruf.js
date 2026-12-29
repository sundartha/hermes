import { antwortMitFrist } from "./antwort-mit-frist.js";
import { WIDERRUF_PREFILL_URL, WIDERRUF_UNDO_URL, WIDERRUF_URL } from "./routes.js";

export const WIDERRUF_LABEL = Object.freeze({ de: "Vertrag widerrufen", en: "Withdraw from contract" });
export const WIDERRUF_SUBMIT_LABEL = Object.freeze({ de: "Widerruf bestätigen", en: "Confirm withdrawal" });

const DEADLINE_MS = 30_000;
const PREFILL_DEADLINE_MS = 5_000;
const REJECTION_ADVICE = Object.freeze({
  400: "widerrufCheckInput",
  429: "widerrufTryLater",
  503: "widerrufTryLater",
});
const UNDO_OUTCOMES = Object.freeze({ 200: "undone", 400: "invalid", 404: "invalid", 409: "ended" });

const postForm = (url, fields) =>
  antwortMitFrist(url, { fristMs: DEADLINE_MS, method: "POST", body: new URLSearchParams(fields) });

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
  const { body } = await antwortMitFrist(WIDERRUF_PREFILL_URL, { fristMs: PREFILL_DEADLINE_MS, credentials: "include" });
  return body;
}
