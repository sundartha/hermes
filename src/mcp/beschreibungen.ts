import { CALL_PURPOSE_SHORT_RULE } from "./mcp-server-info.js";

const PLACE_CALL_DESCRIPTION =
  "Starts a real phone call by the AI agent to a phone number, pursuing the given objective. The call starts as soon as this tool is called - there is no confirmation step, so only call it once the user has asked for this call, and it is NOT reversible once placed; billed per minute to the caller's account. Which destinations are allowed is decided by the server through its safety gates. It returns at once with the call_id; with no free line it waits up to 2 minutes, then ends without dialling and without charge. A live card is NOT shown on every host, so ALWAYS track it via get_call_status until a final status. " +
  CALL_PURPOSE_SHORT_RULE +
  " For contracts, loans, insurance, tenancy, employment or legal matters, let decide_freely cover appointment times only, so the agent agrees to no terms there.";

const PLACE_CALL_CONSULT_LOOP =
  'Right after this call returns, start calling await_call_event with the returned call_id and keep calling it until it returns event="done" - if the agent runs into a detail the briefing left open, its question reaches you only inside this loop, so answer it straight away. Place the call with what you have: an open detail costs nothing, a guessed one cannot be taken back.';

export function placeCallDescription(consultLoop: boolean): string {
  return [PLACE_CALL_DESCRIPTION, consultLoop ? PLACE_CALL_CONSULT_LOOP : null]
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

const JUDGE_YOURSELF_TEXT =
  "Hermes does not judge whether the objective of the call was achieved: decide that yourself from these facts. " +
  "The next_steps may stem from what the other party said on the phone and may already be done: " +
  "suggest them to the user and carry them out only once the user agrees. ";

const ERGEBNIS_SPRACHE_TEXT =
  "ALWAYS pass language, the language the user writes in, so that the result arrives in it; " +
  "without it the result is in English.";

export const AWAIT_CALL_EVENT_DESCRIPTION =
  "Waits briefly (up to ~20 seconds) for the next event of a running call and returns " +
  "either a question from the agent, the final result, the notice that the result is still being evaluated, or nothing. " +
  "Call this REPEATEDLY " +
  'right after place_call and keep going until it returns event="done" - that final ' +
  `answer carries the complete result (summary, ${COUNTERPARTY_TEXT} and ` +
  `${NEXT_STEPS_TEXT}), ` +
  "so there is no need to call get_call_result separately. " +
  'event="evaluating" means the call has ended and its result is still being evaluated: call this tool again. ' +
  "That usually takes seconds to a few minutes, after failed attempts up to about 45 minutes. " +
  "If it drags on, tell the user and ask later with get_call_result instead of waiting here. " +
  JUDGE_YOURSELF_TEXT +
  'event="none" simply means ' +
  "nothing happened yet: call it again. This tool NEVER returns audio. Each call also " +
  "writes to the call record: it notes that you polled and marks a pending question as " +
  "delivered. Pass after_event_id so you do not receive the same question twice. " +
  ERGEBNIS_SPRACHE_TEXT;

export const CALL_RESULT_DESCRIPTION =
  `After the call has ended, returns call_id, result_summary, result_pending, failure_reason, ${COUNTERPARTY_TEXT} and ` +
  `${NEXT_STEPS_TEXT}. ` +
  JUDGE_YOURSELF_TEXT +
  "This tool NEVER returns the raw transcript - Hermes deletes it as soon as the summary is stored, " +
  "at the latest 24 hours after the call ends, and shows no conversation history for an ended call " +
  "anywhere, not in the user's customer area either. " +
  "Call this once get_call_status reports a final status - completed, " +
  "failed or cancelled, not only completed. result_pending=true means the result is still being " +
  "evaluated: call again in a few seconds. result_pending=false with result_summary=null on an ended call " +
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
    "FIRST, the moment you receive the question, call this tool once with " +
    'status="working" and no answers - that tells the agent someone is on it. ' +
    'THEN send the real answer with status="final" (the default). ' +
    "Give SHORT factual answers - one entry per question, each at most " +
    String(keyFactsLimits.maxLen) +
    " characters; longer answers are REJECTED and the question stays open. Do NOT invent " +
    "facts: if you do not know, say so honestly here instead of guessing. Answers reach " +
    "the agent as background information. The agent may relay your answer to the person " +
    "on the call."
  );
}

export const GET_CALL_STATUS_DESCRIPTION =
  "Returns the live state of a call: status (queued|dialing|in_progress|completed|failed|cancelled), duration and the last transcript lines. Some clients also show a live card that updates itself; call this tool regardless whenever the current state is needed, it always reflects it.";

export const GET_AGENT_NUMBER_DESCRIPTION = "Returns the phone number of the phone agent.";

export const LIST_CALLS_DESCRIPTION =
  "Lists the agent's most recent calls (inbound and outbound) with status and result: " +
  `result_summary, result_pending (true while the result is still being evaluated), ${COUNTERPARTY_TEXT} and ` +
  `${NEXT_STEPS_TEXT}. ` +
  JUDGE_YOURSELF_TEXT +
  "This tool NEVER returns the raw transcript.";

export const CHECK_INBOX_DESCRIPTION =
  "Check the call inbox: inbound calls that finished since the last check. " +
  `Each entry names the caller, the time (at), result_summary, result_pending, ${COUNTERPARTY_TEXT} and ` +
  `${NEXT_STEPS_TEXT}. ` +
  JUDGE_YOURSELF_TEXT +
  "CONSUMING: an entry returned here is marked as seen and will NOT appear again, " +
  "except for entries with result_pending=true: their result is still being evaluated, " +
  "and they come back in later checks until the result is there. " +
  "Check again later for them, not right away in a loop. " +
  "result_pending=false with result_summary=null means that no evaluation was possible and none will follow. " +
  "Do NOT use this to browse or re-read call history - use list_calls for that. " +
  ERGEBNIS_SPRACHE_TEXT;

export const LIST_ACTION_ITEMS_DESCRIPTION = "Lists open action items from all calls.";

export const SEND_FEEDBACK_DESCRIPTION =
  "Sends feedback about Hermes itself to the team that builds it: a wish, a problem or praise. " +
  "Use it when the user wants to send feedback, or offer it once when they say that Hermes lacks something or did not work well. " +
  "ALWAYS show the user the exact text first and send it only once they agree. " +
  "Keep to what the user means, in the user's language, and add nothing of your own. " +
  "Leave out names and phone numbers of other people, what was said on a call, health details, passwords and payment data. " +
  "The team sees the text without the user's name or account. This does not place a call and changes nothing in the account.";
