import { CONSULT_EVENT, NO_EVENT } from "../consult/delivery.ts";
import { maskRestrictedText } from "../sperrdaten/eingang.ts";
import { MCP_TEXTS, RUECKFALL_SPRACHE } from "../i18n/eingang.ts";
import { HTTP_SERVICE_UNAVAILABLE } from "../utils/eingang.ts";
import { feld } from "./fehler.ts";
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
import { callOutcomeView, maskiertesErgebnis } from "./anruf-ergebnis.ts";

type Anruf = Parameters<typeof maskiertesErgebnis>[0];
type Ende = ReturnType<typeof maskiertesErgebnis>;

interface Rueckfrage {
  event: string;
  eventId?: string | null;
  questions?: unknown;
}

interface WartenArgumente {
  call_id: string;
  after_event_id?: string | undefined;
  language?: string | undefined;
}

interface WartenAbfrage {
  call: (method: string, path: string) => Promise<Anruf>;
  pollConsult: (path: string) => Promise<Rueckfrage>;
  uiTool: (name: string, config: Record<string, unknown>, handler: (args: WartenArgumente) => Promise<unknown>) => void;
}

interface AntwortArgumente {
  call_id: string;
  event_id: string;
  status: string;
  answers: unknown;
}

interface AntwortAbfrage {
  call: (method: string, path: string, body: { event_id: string; status: string; answers: unknown }) => Promise<{ merged_facts?: unknown } | null | undefined>;
  begriffe: { CONSULT_ANSWER_MODE: { WORKING: string; FINAL: string }; KEY_FACTS_LIMITS: { maxLen: number } };
  uiTool: (name: string, config: Record<string, unknown>, handler: (args: AntwortArgumente) => Promise<unknown>) => void;
}

const ANRUF_BEENDET: readonly string[] = [CONSULT_EVENT.EVALUATING, CONSULT_EVENT.DONE];

const KEIN_ENDE = Object.freeze({
  result_summary: null,
  result_pending: null,
  reached: null,
  counterparty_answer: null,
  next_steps: [],
  no_next_steps: false,
});

function ereignisName(event: Rueckfrage, done: Ende | null): string {
  if (!done) return event.event;
  return done.result_pending ? CONSULT_EVENT.EVALUATING : CONSULT_EVENT.DONE;
}

function awaitEventView({ event, finished }: { event: Rueckfrage; finished: Anruf | null }) {
  const done = finished ? maskiertesErgebnis(finished) : null;
  const outcome = finished ? callOutcomeView(finished) : { status: null, failure_reason: null };
  return {
    event: ereignisName(event, done),
    event_id: event.eventId ?? null,
    questions: Array.isArray(event.questions) ? event.questions.map(maskRestrictedText) : [],
    ...outcome,
    ...(done ?? KEIN_ENDE),
  };
}

const CONSULT_ANSWER_REJECTED_STATUS = 400;
const CONSULT_ANSWER_CONFLICT_STATUS = 409;

async function mitErgebnis(event: Rueckfrage, liesAnruf: () => Promise<Anruf>): Promise<{ event: Rueckfrage; finished: Anruf | null }> {
  if (!ANRUF_BEENDET.includes(event.event)) return { event, finished: null };
  try {
    return { event, finished: await liesAnruf() };
  } catch (err) {
    if (feld(err, "httpStatus") === HTTP_SERVICE_UNAVAILABLE) return { event: NO_EVENT, finished: null };
    throw err;
  }
}

export function registerAwaitCallEvent({ call, pollConsult, uiTool }: WartenAbfrage): void {
  uiTool(
    "await_call_event",
    {
      description: AWAIT_CALL_EVENT_DESCRIPTION,
      annotations: TOOL_ANNOTATIONS.await_call_event,
      inputSchema: awaitCallEventInputSchema(),
      outputSchema: AWAIT_EVENT_OUTPUT,
    },
    async ({ call_id, after_event_id, language = RUECKFALL_SPRACHE }) => {
      const query = after_event_id ? `?after=${encodeURIComponent(after_event_id)}` : "";
      const event = await pollConsult(`/api/calls/${call_id}/consult${query}`);
      const data = awaitEventView(
        await mitErgebnis(event, () => call("GET", `/api/calls/${call_id}?language=${encodeURIComponent(language)}`)),
      );
      return {
        content: [{ type: "text", text: jsonText(data) }],
        structuredContent: data,
      };
    },
  );
}

export function registerAnswerConsult({ call, uiTool, begriffe }: AntwortAbfrage): void {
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
            content: [{ type: "text", text: MCP_TEXTS.en.consultAckAccepted }],
            structuredContent: { accepted: true, merged_facts: 0 },
          };
        }
        const mergedFacts =
          typeof answerResponse?.merged_facts === "number" ? answerResponse.merged_facts : 0;
        return {
          content: [{ type: "text", text: MCP_TEXTS.en.consultAnswerAccepted(mergedFacts) }],
          structuredContent: { accepted: true, merged_facts: mergedFacts },
        };
      } catch (err) {
        const httpStatus = feld(err, "httpStatus");
        if (httpStatus === CONSULT_ANSWER_REJECTED_STATUS)
          return notAccepted(MCP_TEXTS.en.consultAnswerRejected);
        if (httpStatus === CONSULT_ANSWER_CONFLICT_STATUS)
          return notAccepted(MCP_TEXTS.en.consultNoLongerOpen);
        throw err;
      }
    },
  );
}
