import { CALL_PURPOSE_SHORT_RULE } from "./mcp-server-info.ts";

const PLACE_CALL_DESCRIPTION =
  "Starts a real phone call by the AI agent to a phone number, pursuing the given objective. Meant for a call the user has asked for. " +
  "The call starts as soon as this tool is called, there is no confirmation step, and it is NOT reversible once placed; billed per minute to the caller's account. " +
  "Which destinations are allowed is decided by the server through its safety gates. " +
  "It returns at once with the call_id; with no free line it waits up to 2 minutes, then ends without dialling and without charge. " +
  "The current state is available from get_call_status, also on hosts that show no live card. " +
  CALL_PURPOSE_SHORT_RULE;

const PLACE_CALL_CONSULT =
  "If the agent runs into a detail the briefing left open, its question is delivered by await_call_event while the call is running, and so is the final result.";

export function placeCallDescription(consultLoop: boolean): string {
  return [PLACE_CALL_DESCRIPTION, consultLoop ? PLACE_CALL_CONSULT : null]
    .filter(Boolean)
    .join(" ");
}

export const CANCEL_CALL_DESCRIPTION =
  "Cancels the call record and stops billing right away. Whether the phone line itself actually drops is NOT guaranteed on every call path - when it is not, the response says so explicitly instead of claiming a clean hangup.";

const NEXT_STEPS_TEXT =
  "next_steps (a list of {who, what, until} for everything that remains to be done after the call, including requests such as a callback; " +
  'who is "assistant" (you), "customer" (your user), "counterparty" (the other party on the phone) or null if unknown; ' +
  "until is a deadline or agreed time as an optional date or date-time; Hermes enters nothing into any calendar) " +
  "with no_next_steps (true only if the call was evaluated and nothing remains to be done; " +
  "an empty list with no_next_steps=false means that this is not known)";

const COUNTERPARTY_TEXT =
  'reached (who answered: "person", "mailbox", "nobody" or null if unknown), ' +
  'counterparty_answer ({kind, text} with kind "agreed" or "declined", only when words of the other party in the call prove it, otherwise null)';

const EINORDNUNG_TEXT =
  "Hermes does not judge whether the objective of the call was achieved. " +
  "The next_steps may stem from what the other party said on the phone and may already be done. ";

const ERGEBNIS_SPRACHE_TEXT = "The result texts come in the given language, without one in English.";

export const AWAIT_CALL_EVENT_DESCRIPTION =
  "Waits briefly (up to ~20 seconds) for the next event of a running call and returns one of four events. " +
  'event="consult" carries a question from the agent. ' +
  'event="none" means that nothing has happened yet. ' +
  'event="evaluating" means that the call has ended and its result is still being evaluated, ' +
  "which usually takes seconds to a few minutes, after failed attempts up to about 45 minutes. " +
  `event="done" carries the complete result, the same as get_call_result: summary, ${COUNTERPARTY_TEXT} and ` +
  `${NEXT_STEPS_TEXT}. ` +
  EINORDNUNG_TEXT +
  "Returns no audio. Each call also writes to the call record: it notes the poll and marks a pending question as delivered. " +
  "With after_event_id, a question that was already delivered is not returned again. " +
  ERGEBNIS_SPRACHE_TEXT;

export const CALL_RESULT_DESCRIPTION =
  `After the call has ended, returns call_id, result_summary, result_pending, failure_reason, ${COUNTERPARTY_TEXT} and ` +
  `${NEXT_STEPS_TEXT}. ` +
  EINORDNUNG_TEXT +
  "This tool NEVER returns the raw transcript - Hermes deletes it as soon as the summary is stored, " +
  "at the latest 24 hours after the call ends, and shows no conversation history for an ended call " +
  "anywhere, not in the user's customer area either. " +
  "Available once the call has a final status: completed, failed or cancelled. " +
  "result_pending=true means that the result is still being evaluated and is available a little later. " +
  "result_pending=false with result_summary=null on an ended call " +
  "means that no evaluation was possible and none will follow. For a failed call failure_reason names what went wrong " +
  "and result_summary may be null.";

export const AGENT_STATUS_DESCRIPTION =
  "Returns the status of the phone agent with these fields: number (the agent's phone " +
  "number, or null), owner (the account owner's name, or null), calls (number of calls so " +
  "far), callsThisMonth (number of calls started since the beginning of the current calendar month), planUsagePercent (share of the monthly minute quota used, in percent, or null if " +
  "no quota is set), permissions (what the agent may share: summaries, personal data, bank " +
  "data), statusLine (one line with the subscription state, phone number, share of talk time left in percent, " +
  "next step and contact), portalUrl (link to \"Your subscription\" in the Hermes dashboard for plan, card, " +
  "invoices and cancellation; without a running subscription, link to the overview of plans on the " +
  "Hermes website), numberStatusText (one sentence on the phone number setup, " +
  "empty once the number is active).";

export function answerConsultDescription(keyFactsLimits: { maxLen: number }): string {
  return (
    "Answers a question the phone agent asked during a running call. " +
    'status="working" acknowledges the question without an answer and tells the agent that someone is on it; ' +
    "without an acknowledgement the agent soon moves on. " +
    'status="final" (the default) carries the answers, one short entry per question, each at most ' +
    String(keyFactsLimits.maxLen) +
    " characters; longer answers are rejected and the question stays open. " +
    '"Not known" is a valid answer. ' +
    "Answers reach the agent as background information, and it may relay them to the person on the call."
  );
}

export const GET_CALL_STATUS_DESCRIPTION =
  "Returns the live state of a call: status (queued|dialing|in_progress|completed|failed|cancelled), duration and the last transcript lines. The answer always reflects the current state, also where a client shows a live card that updates itself.";

export const GET_AGENT_NUMBER_DESCRIPTION = "Returns the phone number of the phone agent.";

export const LIST_CALLS_DESCRIPTION =
  "Lists the agent's most recent calls (inbound and outbound) with status and result: " +
  `result_summary, result_pending (true while the result is still being evaluated), ${COUNTERPARTY_TEXT} and ` +
  `${NEXT_STEPS_TEXT}. ` +
  EINORDNUNG_TEXT +
  "This tool NEVER returns the raw transcript.";

export const CHECK_INBOX_DESCRIPTION =
  "Returns the call inbox: inbound calls that finished since the last check. " +
  `Each entry names the caller, the time (at), result_summary, result_pending, ${COUNTERPARTY_TEXT} and ` +
  `${NEXT_STEPS_TEXT}. ` +
  EINORDNUNG_TEXT +
  "CONSUMING: an entry returned here is marked as seen and will NOT appear again, " +
  "except for entries with result_pending=true: their result is still being evaluated, " +
  "and they come back in later checks until the result is there. " +
  "result_pending=false with result_summary=null means that no evaluation was possible and none will follow. " +
  "The call history, including entries already seen, is available from list_calls. " +
  ERGEBNIS_SPRACHE_TEXT;

export const LIST_ACTION_ITEMS_DESCRIPTION = "Lists open action items from all calls.";

export const SEND_FEEDBACK_DESCRIPTION =
  "Sends feedback about Hermes itself to the team that builds it: a wish, a problem or praise. " +
  "Meant for text the user wants to send and has approved word for word. " +
  "It is not meant for names and phone numbers of other people, what was said on a call, health details, passwords or payment data. " +
  "The team sees the text without the user's name or account. This does not place a call and changes nothing in the account.";
