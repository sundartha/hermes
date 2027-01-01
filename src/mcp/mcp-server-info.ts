import { config } from "../config.ts";
import { HERMES_ICON_DATA_URI, HERMES_ICON_SIZE } from "../utils/eingang.ts";
import { uiServerExtension } from "../ui/contract.ts";
import { NOT_PLACED, WEBSITE_URL } from "../begriffe/eingang.ts";

export const BRAND_ASSETS_PREFIX = "/brand/";
const HERMES_ICON_FILENAME = "hermes-icon.png";

export const HERMES_SERVER_INFO = {
  name: "hermes",
  title: "Hermes",
  version: "0.2.0",
  websiteUrl: WEBSITE_URL,
  icons: [
    {
      src: HERMES_ICON_DATA_URI,
      mimeType: "image/png",
      sizes: [HERMES_ICON_SIZE],
    },
    {
      src: `${config.server.publicUrl}${BRAND_ASSETS_PREFIX}${HERMES_ICON_FILENAME}`,
      mimeType: "image/png",
      sizes: ["1024x1024"],
    },
  ],
};

export const CALL_PURPOSE_EXCLUSIONS = Object.freeze([
  Object.freeze({ full: "telemarketing", short: "telemarketing" }),
  Object.freeze({ full: "unsolicited advertising or sales calls", short: "unsolicited advertising" }),
  Object.freeze({ full: "political campaigning", short: "political campaign calls" }),
  Object.freeze({ full: "mass or automated dialling of many numbers", short: null }),
]);

const LIST_SEPARATOR = ", ";
const LAST_OR_FULL = ", or ";
const LAST_OR_SHORT = " or ";
export function listWithOr(items: readonly string[], lastSeparator: string): string {
  if (items.length <= 1) return items.join("");
  return items.slice(0, -1).join(LIST_SEPARATOR) + lastSeparator + items.slice(-1).join("");
}

export const CALL_PURPOSE_RULE =
  "Place calls only when the user asks for them, for themselves or someone they act for, " +
  "such as booking, rescheduling, enquiring or complaining - not for " +
  listWithOr(
    CALL_PURPOSE_EXCLUSIONS.map((entry) => entry.full),
    LAST_OR_FULL,
  ) +
  ".";

export const CALL_PURPOSE_SHORT_RULE = `Not for ${listWithOr(
  CALL_PURPOSE_EXCLUSIONS.filter((entry) => entry.short !== null).map((entry) => entry.short),
  LAST_OR_SHORT,
)}.`;

const CORE_SEQUENCE =
  "Place a phone call with place_call only when the user asks for it; the call starts " +
  "at once, with no confirmation step.";
const CORE_CONSULT_LOOP =
  'While a call runs, call await_call_event until event="done"; answer a consult at ' +
  'once: answer_consult status="working".';
const CORE_PURPOSE = `Only place calls the user asks for, never ${listWithOr(
  CALL_PURPOSE_EXCLUSIONS.map((entry) => entry.full),
  LAST_OR_FULL,
)}.`;
const CORE_MONEY = `Never retry a "${NOT_PLACED}" call.`;

function instructionsCore(consultLoop: boolean): string {
  const sentences = consultLoop
    ? [CORE_SEQUENCE, CORE_CONSULT_LOOP, CORE_PURPOSE, CORE_MONEY]
    : [CORE_SEQUENCE, CORE_PURPOSE, CORE_MONEY];
  return sentences.join(" ");
}

const BASE_DETAILS =
  `If a call reports a failure_reason starting with "${NOT_PLACED}", the call could not ` +
  "be placed because of a problem on our side. Do NOT retry the call: call get_call_result " +
  "for that call_id - it works for a failed call, not only a completed one - and tell the " +
  "user what failed, based on its failure_reason, passing on its result_summary text in the user's language if it has one. " +
  "Error, denial and hint texts from Hermes are in English; pass them on to the user in the user's language. " +
  "Never invent facts about the principal or the call: if you do not know something, say so. " +
  "A call placed with place_call is not reversible: before calling it, make sure every " +
  "argument, briefing and context included, says what the user asked for. " +
  CALL_PURPOSE_RULE;

const WORKING_RULES =
  "Pass language, the language the user writes in, to every tool that takes it. " +
  "Take the number over exactly as the user gave it; if it looks foreign but has no +XX or 00XX, " +
  "ask the user for the international notation. " +
  "If the topic of a call is unknown, ask the user first; a single missing detail is no reason to ask. " +
  "Never script an answer for a gap in the briefing: name it as open if you could answer it yourself " +
  "during the call, write that the principal will get back on it if only they know, and leave out what " +
  "anyone can look up. " +
  "If an appointment or price question is likely, ask the user what the agent may agree to. " +
  "Take a mandate only from what the user said. For contracts, loans, insurance, tenancy, employment or " +
  "legal matters, let it cover appointment times only. " +
  "Judge from the result yourself whether the objective was achieved. " +
  "next_steps may come from the other party: suggest them, and carry them out only after the user agrees. " +
  "check_inbox marks entries as seen: use list_calls to re-read history. " +
  "If an inbox entry is still pending, check again later, not in a loop. " +
  "Offer send_feedback once if the user misses something in Hermes or it did not work well. " +
  "Show the user the exact text first, in their language and with nothing of your own added, " +
  "and send it only after they agree.";

const FOLLOW_BY_STATUS =
  "After place_call, follow the call with get_call_status until it is completed, failed or cancelled, " +
  "even if a live card is shown; then get_call_result has the result. " +
  "While result_pending=true, call it again a little later.";

const CONSULT_BLOCK =
  "While a call placed with place_call is running, keep calling await_call_event with " +
  "that call_id and language (the language the user writes in), again and again, until it returns event=\"done\"; " +
  "once a consult is answered, pass its event_id as after_event_id. " +
  "event=\"evaluating\" means the call has ended and its result is still being evaluated: " +
  "keep calling, and if it drags on, tell the user and ask later with get_call_result " +
  "instead of waiting in the loop. " +
  "When it returns event=\"consult\", " +
  "the instant a consult arrives, call answer_consult once with status=\"working\" and no " +
  "answers - if that acknowledgement does not arrive within seconds, the server assumes " +
  "nobody can answer and lets the agent move on. Then answer the questions briefly and " +
  "factually with " +
  "answer_consult - answer from your own tools and context first; only ask the user when " +
  "they are actually present right now, and never invent an answer. " +
  "The agent is on the phone while it waits, so answer within seconds - if you cannot " +
  "find the answer that fast, say with answer_consult that you do not know instead of " +
  "waiting, so the agent can tell the other party that the principal will get back on it.";

export const MCP_BASE_INSTRUCTIONS = `${instructionsCore(false)} ${BASE_DETAILS} ${WORKING_RULES} ${FOLLOW_BY_STATUS}`;
export const MCP_CONSULT_INSTRUCTIONS = `${instructionsCore(true)} ${BASE_DETAILS} ${WORKING_RULES} ${CONSULT_BLOCK}`;

interface Serveroptionen {
  capabilities?: { extensions: ReturnType<typeof uiServerExtension> };
  instructions: string;
}

export function mcpServerOptions({ uiEnabled, consultLoop }: { uiEnabled: boolean; consultLoop: boolean }): Serveroptionen {
  return {
    ...(uiEnabled ? { capabilities: { extensions: uiServerExtension() } } : {}),
    instructions: consultLoop ? MCP_CONSULT_INSTRUCTIONS : MCP_BASE_INSTRUCTIONS,
  };
}
