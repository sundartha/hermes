import { CONSULT_EVENT } from "../consult/delivery.ts";
import { maskRestrictedText } from "../restricted-data.ts";
import { jsonText, notAccepted } from "./ausgabe.ts";
import { rejectRestrictedData } from "./eingabe.ts";
import {
  AWAIT_EVENT_OUTPUT,
  ANSWER_CONSULT_OUTPUT,
  awaitCallEventInputSchema,
  answerConsultInputSchema,
} from "./schemata.ts";
import { AWAIT_CALL_EVENT_DESCRIPTION, answerConsultDescription } from "./beschreibungen.ts";
import { TOOL_ANNOTATIONS } from "./metadaten.ts";
import { callOutcomeView, pickTranscript, maskedResultCard, maskedNextSteps } from "./anruf-ergebnis.ts";
import type { AnrufTexte } from "./anruf-ergebnis.ts";

type Anruf = Parameters<typeof pickTranscript>[1];
type Ende = ReturnType<typeof pickTranscript>;

interface Rueckfrage {
  event: string;
  eventId?: string | null;
  questions?: unknown;
}

interface RueckfrageTexte {
  consultAckAccepted: string;
  consultAnswerAccepted: (mergedFacts: number) => string;
  consultAnswerRejected: string;
  consultNoLongerOpen: string;
}

type AwaitTexte = RueckfrageTexte & AnrufTexte;

interface WartenAbfrage {
  call: (method: string, path: string) => Promise<Anruf>;
  pollConsult: (path: string) => Promise<Rueckfrage>;
  loc: { mcp: AwaitTexte };
  uiTool: (name: string, config: Record<string, unknown>, handler: (args: { call_id: string; after_event_id?: string | undefined }) => Promise<unknown>) => void;
}

interface AntwortArgumente {
  call_id: string;
  event_id: string;
  status: string;
  answers: unknown;
}

interface AntwortAbfrage {
  call: (method: string, path: string, body: { event_id: string; status: string; answers: unknown }) => Promise<{ merged_facts?: unknown } | null | undefined>;
  loc: { mcp: RueckfrageTexte };
  begriffe: { CONSULT_ANSWER_MODE: { WORKING: string; FINAL: string }; KEY_FACTS_LIMITS: { maxLen: number } };
  uiTool: (name: string, config: Record<string, unknown>, handler: (args: AntwortArgumente) => Promise<unknown>) => void;
}

function endeFelder(done: Ende | null) {
  return {
    result_summary: done?.result_summary ?? null,
    objective_achieved: done?.objective_achieved ?? null,
    result_state: done?.result_state ?? null,
    result_reason: done?.result_reason ?? null,
  };
}

function awaitEventView({ callId, event, finished, texts }: { callId: string; event: Rueckfrage; finished: Anruf | null; texts: AwaitTexte }) {
  const done = finished ? pickTranscript(callId, finished, texts) : null;
  const result = finished?.result;
  const outcome = finished ? callOutcomeView(finished) : { status: null, failure_reason: null };
  return {
    event: event.event,
    event_id: event.eventId ?? null,
    questions: Array.isArray(event.questions) ? event.questions.map(maskRestrictedText) : [],
    ...outcome,
    ...endeFelder(done),
    ...maskedResultCard(result),
    next_steps: maskedNextSteps(result),
  };
}

const CONSULT_ANSWER_REJECTED_STATUS = 400;
const CONSULT_ANSWER_CONFLICT_STATUS = 409;

export function registerAwaitCallEvent({ call, pollConsult, loc, uiTool }: WartenAbfrage): void {
  uiTool(
    "await_call_event",
    {
      description: AWAIT_CALL_EVENT_DESCRIPTION,
      annotations: TOOL_ANNOTATIONS.await_call_event,
      inputSchema: awaitCallEventInputSchema(),
      outputSchema: AWAIT_EVENT_OUTPUT,
    },
    async ({ call_id, after_event_id }) => {
      const query = after_event_id ? `?after=${encodeURIComponent(after_event_id)}` : "";
      const event = await pollConsult(`/api/calls/${call_id}/consult${query}`);
      const finished =
        event.event === CONSULT_EVENT.DONE ? await call("GET", `/api/calls/${call_id}`) : null;
      const data = awaitEventView({ callId: call_id, event, finished, texts: loc.mcp });
      return {
        content: [{ type: "text", text: jsonText(data) }],
        structuredContent: data,
      };
    },
  );
}

export function registerAnswerConsult({ call, loc, uiTool, begriffe }: AntwortAbfrage): void {
  const answerMode = begriffe.CONSULT_ANSWER_MODE;
  uiTool(
    "answer_consult",
    {
      description: answerConsultDescription(begriffe.KEY_FACTS_LIMITS),
      annotations: TOOL_ANNOTATIONS.answer_consult,
      inputSchema: answerConsultInputSchema(begriffe),
      outputSchema: ANSWER_CONSULT_OUTPUT,
    },
    async ({ call_id, event_id, status, answers }) => {
      rejectRestrictedData({ answers }, []);
      try {
        const answerResponse = await call("POST", `/api/calls/${call_id}/consult/answer`, {
          event_id,
          status,
          answers,
        });
        if (status === answerMode.WORKING) {
          return {
            content: [{ type: "text", text: loc.mcp.consultAckAccepted }],
            structuredContent: { accepted: true, merged_facts: 0 },
          };
        }
        const mergedFacts =
          typeof answerResponse?.merged_facts === "number" ? answerResponse.merged_facts : 0;
        return {
          content: [{ type: "text", text: loc.mcp.consultAnswerAccepted(mergedFacts) }],
          structuredContent: { accepted: true, merged_facts: mergedFacts },
        };
      } catch (err) {
        const httpStatus: unknown = Reflect.get(Object(err), "httpStatus");
        if (httpStatus === CONSULT_ANSWER_REJECTED_STATUS)
          return notAccepted(loc.mcp.consultAnswerRejected);
        if (httpStatus === CONSULT_ANSWER_CONFLICT_STATUS)
          return notAccepted(loc.mcp.consultNoLongerOpen);
        throw err;
      }
    },
  );
}
