import { z } from "zod";
import { RECIPIENT_NAME_MAX_LENGTH, WUNSCH_MAX_ZEICHEN, openingSentenceSchema } from "../begriffe/eingang.ts";
import { sprachangabeField } from "../i18n/eingang.ts";

const CALL_SUBJECT_OUTPUT = {
  to: z.string().nullable().optional(),
  objective: z.string().nullable().optional(),
};

export const CALL_STATUS_OUTPUT = {
  call_id: z.string(),
  ...CALL_SUBJECT_OUTPUT,
  status: z.string(),
  duration_s: z.number(),
  server_time: z.string().optional(),
  started_at: z.string().nullable().optional(),
  answered_at: z.string().nullable().optional(),
  last_transcript_lines: z.array(z.object({ role: z.string(), text: z.string() })),
  failure_reason: z.string().nullable(),
};

const NEXT_STEP_OUTPUT = z.object({
  who: z.string().nullable(),
  what: z.string(),
  until: z.string().nullable(),
});

const COUNTERPARTY_ANSWER_OUTPUT = z.object({ kind: z.string(), text: z.string() });

const ERGEBNIS_OUTPUT = {
  result_summary: z.string().nullable(),
  result_pending: z.boolean(),
  reached: z.string().nullable(),
  counterparty_answer: COUNTERPARTY_ANSWER_OUTPUT.nullable(),
  next_steps: z.array(NEXT_STEP_OUTPUT),
  no_next_steps: z.boolean(),
};

export const CALL_RESULT_OUTPUT = {
  call_id: z.string(),
  ...CALL_SUBJECT_OUTPUT,
  failure_reason: z.string().nullable(),
  ...ERGEBNIS_OUTPUT,
};

export const AWAIT_EVENT_OUTPUT = {
  event: z.string(),
  event_id: z.string().nullable(),
  questions: z.array(z.string()),
  status: z.string().nullable(),
  failure_reason: z.string().nullable(),
  ...ERGEBNIS_OUTPUT,
  result_pending: z.boolean().nullable(),
};

export const ANSWER_CONSULT_OUTPUT = {
  accepted: z.boolean(),
  merged_facts: z.number(),
};

const CONTEXT_RECEIVED_OUTPUT = z.object({
  active: z.boolean(),
  summary: z.boolean(),
  key_facts_count: z.number(),
  recipient_relationship: z.boolean(),
  desired_outcome: z.boolean(),
});

export const CALL_OUTPUT = {
  ...CALL_STATUS_OUTPUT,
  recipient_name: z.string().nullable().optional(),
  result_summary: z.string().nullable(),
  context_received: CONTEXT_RECEIVED_OUTPUT,
  deduplicated: z.boolean(),
  plan_minutes_per_call_minute: z.number().nullable(),
  max_call_minutes: z.number().nullable(),
};

export const AGENT_STATUS_OUTPUT = {
  number: z.string().nullable(),
  owner: z.string().nullable(),
  calls: z.number(),
  callsThisMonth: z.number(),
  planUsagePercent: z.number().nullable(),
  permissions: z.string(),
  statusLine: z.string(),
  portalUrl: z.string(),
  numberStatusText: z.string(),
};

export const MY_NUMBER_OUTPUT = { number: z.string().nullable(), numberStatusText: z.string() };

const CALL_LIST_ENTRY = z.object({
  id: z.string(),
  direction: z.string(),
  counterparty: z.string().nullable(),
  status: z.string(),
  startedAt: z.string(),
  ...ERGEBNIS_OUTPUT,
});
export const CALLS_OUTPUT = { calls: z.array(CALL_LIST_ENTRY) };

const INBOX_ENTRY = z.object({
  call_id: z.string(),
  caller: z.string().nullable(),
  at: z.string().nullable(),
  ...ERGEBNIS_OUTPUT,
  action_items: z.array(z.string()),
  action_required: z.boolean(),
});
export const INBOX_OUTPUT = { entries: z.array(INBOX_ENTRY), remaining: z.number() };

const INCLUDE_SEEN_FIELD = z
  .boolean()
  .optional()
  .describe("Re-read entries that were already marked as seen. Changes NO marker.");

const OPEN_QUESTIONS_FIELD = z
  .array(z.string())
  .optional()
  .describe(
    "A few (max. 10) short questions that are still open BEFORE the call and that only the principal can answer. They are asked while the phone is ringing, so the agent starts the conversation with the answers.",
  );

function mandateFields() {
  return {
    decide_freely: z
      .string()
      .optional()
      .describe(
        "The authorisation - what the agent may commit to in the call WITHOUT asking back, e.g. 'appointment on any weekday between 9 and 12, up to 60 euros'. Phrase it concretely enough that a yes/no decision can be derived from it on the phone; vague frames ('flexible', 'sometime') do not help. Never invent one: take the frame from what the user has already said, otherwise leave the field out. In calls about contracts, loans, insurance, tenancy, employment or legal matters it is meant to cover appointment times only. Outside this frame the agent commits to nothing and takes a message; WITHOUT this field that applies to every proposal. Hard prohibitions do NOT belong here, they belong in constraints.",
      ),
    fallback_order: z
      .string()
      .optional()
      .describe(
        "Preference order the agent works through on its own if the first choice does not work, e.g. 'Thursday morning first, otherwise Friday, otherwise next week'. Without this field it will not try any alternative on its own.",
      ),
  };
}

function mandateField() {
  return z
    .object(mandateFields())
    .optional()
    .describe(
      "Optional advance MANDATE: the frame within which the agent may decide ITSELF in the conversation, instead of returning every question as a message. Through this the agent books NOTHING and gets NO calendar access - it only commits verbally to what the user allowed in advance. Ask the user about their frame when an appointment or price question is to be expected in the call; without a mandate the agent can only answer 'When suits you?' with 'I will pass that on'. In a conflict with constraints, constraints ALWAYS win.",
    );
}

function contextFields() {
  return {
    summary: z
      .string()
      .optional()
      .describe("Only so the agent can state why it calls: 1-3 sentences, not a copy of the chat."),
    key_facts: z
      .array(z.string())
      .optional()
      .describe(
        "Only facts the agent must state correctly, e.g. names, dates; max. 10 short items. NO secrets/passwords/payment data.",
      ),
    recipient_relationship: z
      .string()
      .optional()
      .describe(
        "Only if it sets the tone: how the principal knows the called party, e.g. 'regular hairdresser'.",
      ),
    desired_outcome: z
      .string()
      .optional()
      .describe(
        "Only so the agent knows when it is done: the result the principal wants, briefly.",
      ),
    open_questions: OPEN_QUESTIONS_FIELD,
  };
}

function contextField() {
  return z
    .object(contextFields())
    .optional()
    .describe(
      "Optional structured BACKGROUND, only for what the briefing lacks: fill a subfield only when this call needs it. The agent speaks as the principal's personal AI assistant, NEVER as you. NO secrets; sensitive details only as needed.",
    );
}

function recipientNameField() {
  const eingabe = z.string().max(RECIPIENT_NAME_MAX_LENGTH).optional();
  return eingabe.describe(
    "Optional: name of the party being called, as the user gave it. Shown only in the call card headline, never spoken.",
  );
}

const OPENING_SENTENCE_BESCHREIBUNG =
  "The reason for the call as exactly ONE complete declarative sentence in the language of the call, first person, starting with the equivalent of 'I am calling to ...' or 'I am calling because ...'. Hermes speaks it VERBATIM inside its greeting, right after 'Hey, it's Hermes, your AI assistant.' (call to the user's own number) or after 'Hello, this is Hermes.' and before the AI disclosure (anyone else), so it must fit both. NO greeting, NO introduction, NO mention of AI, NO prices or promises, NO second sentence, NO question mark - use an indirect question ('I am calling to ask whether ...') ONLY if you need their answer before you go on. At most 200 characters, no square brackets or braces. Good: 'I am calling to book a men's haircut for Saturday morning.', 'I am calling to ask whether you have time tomorrow at eight.', 'I am calling about the latest news.' Bad: 'Do you have time tomorrow at eight?', 'Hi, this is Max's assistant.', 'Book an appointment'. Hermes never writes or replaces it.";

export function placeCallRequestSchema(): z.ZodRawShape {
  return {
    to: z
      .string()
      .describe(
        "Take the destination number over EXACTLY as the user gave it - copy the digits character by character, NEVER convert them or reshape them into E.164 (reshaping introduces digit errors; the server normalises deterministically). A national notation with a leading 0 is resolved by the server via the user's home country; international destinations need +XX/00XX - if a number looks like a foreign national format, ask the user for the international notation instead of guessing. Checked server-side by the safety gates (permission profile/allowlist, denylist, country).",
      ),
    objective: z
      .string()
      .describe(
        "The goal of the call as ONE first-person sentence from the perspective of the calling assistant - the agent works towards it in the conversation; it is not spoken as the greeting (that is opening_sentence). Phrase it the way a human states their concern, e.g. 'I would like to book a men's haircut for Max on Saturday morning.' NO bare-infinitive stub like 'Book an appointment'. ALWAYS name a concrete topic/occasion when it is known; if the topic itself is still unknown, ask the user FIRST, instead of sending off a vague task - a single missing detail is not a reason to ask, it belongs in the briefing or stays open. Background and details do NOT belong here, they belong in the briefing.",
      ),
    opening_sentence: openingSentenceSchema().describe(OPENING_SENTENCE_BESCHREIBUNG),
    recipient_name: recipientNameField(),
    briefing: z
      .string()
      .optional()
      .describe(
        "Only the context this call needs: what it is about, the names involved, relevant preferences and history, the desired outcome and tone. SUMMARISE instead of copying in raw. NO secrets, passwords or payment data. Sensitive details only as needed. Write only what you KNOW: never script an answer for a detail you are missing. For each gap, decide: could you answer it yourself during the call from your own tools and context? Then leave the gap open and declare that in one line. Can only the principal know it? Then write the honest line that they will get back on it. Can anyone look it up? Then write nothing. The agent speaks as the principal's personal AI assistant, not as you; phrase the context from their perspective.",
      ),
    constraints: z
      .string()
      .optional()
      .describe(
        "Hard limits the agent must not cross in the conversation, e.g. 'Not before 10 am, at most 40 euros, do not promise a deposit.'",
      ),
    mandate: mandateField(),
    context: contextField(),
    language: z
      .string()
      .min(1)
      .describe(
        "REQUIRED. The language the user writes in this conversation with you - any language code, e.g. es or pt-br. " +
          "There is no default. It is the start language of the call and the language of the call card and its texts. " +
          "The agent may switch during the call, to any language. A malformed code is REJECTED with an " +
          "error. The chosen language also sets the language of the mandatory AI disclosure; " +
          "if it has no disclosure text of its own, the disclosure is spoken in English.",
      ),
  };
}

export function callIdInputSchema(): z.ZodRawShape {
  return { call_id: z.string().describe("The call_id from place_call") };
}

function anzeigeSpracheField() {
  return sprachangabeField().describe(
    "REQUIRED. The language the user writes in this conversation with you - any language code, e.g. es or pt-br. " +
      "There is no default. It is the language of the labels shown to the user and of the result texts of a call (summary, answer of the other party and next steps); " +
      "it does not change the language of the call. " +
      "A malformed code is REJECTED with an error.",
  );
}

function ergebnisSpracheField() {
  return sprachangabeField()
    .optional()
    .describe(
      "The language the user writes in this conversation with you - any language code, e.g. es or pt-br. " +
        "ALWAYS pass it: it is the language of the result texts (summary, answer of the other party and next steps). " +
        "Without it they come in English. It does not change the language of the call. " +
        "A malformed code is REJECTED with an error.",
    );
}

export function anzeigeInputSchema(): z.ZodRawShape {
  return { language: anzeigeSpracheField() };
}

export function anrufAnzeigeInputSchema(): z.ZodRawShape {
  return { ...callIdInputSchema(), ...anzeigeInputSchema() };
}

export function checkInboxInputSchema(): z.ZodRawShape {
  return { include_seen: INCLUDE_SEEN_FIELD, language: ergebnisSpracheField() };
}

export function awaitCallEventInputSchema(): z.ZodRawShape {
  return {
    ...callIdInputSchema(),
    after_event_id: z
      .string()
      .optional()
      .describe(
        "The event_id you last handled. Pass it so you do not receive the same question twice.",
      ),
    language: ergebnisSpracheField(),
  };
}

export function answerConsultInputSchema(begriffe: { CONSULT_ANSWER_MODE: { WORKING: string; FINAL: string } }): z.ZodRawShape {
  const answerMode = begriffe.CONSULT_ANSWER_MODE;
  return {
    ...callIdInputSchema(),
    event_id: z.string().describe("The event_id from await_call_event"),
    status: z
      .enum([answerMode.WORKING, answerMode.FINAL])
      .optional()
      .describe(
        '"working" = acknowledge immediately, no answers needed. "final" (default) = the answer.',
      ),
    answers: z
      .array(z.string())
      .optional()
      .describe(
        "One short answer per open question, in the order the questions were given. " +
          'Required unless status is "working".',
      ),
  };
}

export const SEND_FEEDBACK_OUTPUT = { received: z.boolean(), reply_by_email: z.boolean() };

export function sendFeedbackInputSchema(): z.ZodRawShape {
  const text = z.string().min(1).max(WUNSCH_MAX_ZEICHEN);
  return {
    feedback: text.describe("The feedback exactly as the user approved it, in the language the user writes in."),
    language: sprachangabeField().describe(
      "REQUIRED. The language the feedback is written in - any language code, e.g. es or pt-br. A malformed code is REJECTED with an error.",
    ),
    reply_by_email: z
      .boolean()
      .optional()
      .describe(
        "true ONLY if the user said that the Hermes team may answer by email. The team then sees the email address of the user's Hermes account. Without it nobody can reply.",
      ),
  };
}
