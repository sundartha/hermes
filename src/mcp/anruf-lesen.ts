import { WIDGET_LOCALE_META_KEY, primaryLanguage } from "../ui/widget-i18n.js";
import { WIDGET_CALLS, type WidgetId } from "../ui/widget-catalog.ts";
import { textePaketFuer } from "../i18n/texte-paket.ts";
import { STARTSPRACHE } from "../konfiguration/standardsprache.ts";
import { maskRestrictedText } from "../restricted-data.ts";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { jsonText, errText, makeDateFormatter } from "./ausgabe.ts";
import { requireFields } from "./gateway.ts";
import {
  CALL_STATUS_OUTPUT,
  CALL_RESULT_OUTPUT,
  CALLS_OUTPUT,
  callIdInputSchema,
} from "./schemata.ts";
import {
  CALL_RESULT_DESCRIPTION,
  GET_CALL_STATUS_DESCRIPTION,
  LIST_CALLS_DESCRIPTION,
} from "./beschreibungen.ts";
import { TOOL_ANNOTATIONS } from "./metadaten.ts";
import { MS_PER_SECOND } from "../utils/timer.ts";
import { fehlschlagSatzFremd } from "./fehlschlag-satz.ts";
import { mapStatus, callOutcomeView, pickTranscript, maskedNextSteps, maskedTranscript, stimmenMeta } from "./anruf-ergebnis.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";
import { beschriftungenMeta } from "./widget-beschriftungen.ts";

const LAST_TRANSCRIPT_LINES = 6;

type Anruf = Omit<Parameters<typeof callOutcomeView>[0], "transcript"> & {
  id: string;
  direction: string;
  to?: string | null;
  from?: string | null;
  goal?: string | null;
  summary?: string | null;
  startedAt: string | number;
  answeredAt?: unknown;
  endedAt?: unknown;
  language?: string;
  transcript: { role?: string; text: string }[];
};

type Texte = ReturnType<typeof textePaketFuer>;

interface ListeneintragAnsicht {
  id: string;
  direction: string;
  counterparty: string | null;
  status: ReturnType<typeof mapStatus>;
  startedAt: string;
  summary?: string;
}

type Abrufer = (method: string, path: string) => Promise<Anruf>;
type WerkzeugRegistrierer = (name: string, config: Record<string, unknown>, handler: (args: { call_id: string }) => Promise<unknown>) => void;

function validTimestamp(value: unknown): string | null {
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null;
}

export function callTimestamps(callRecord: { startedAt?: unknown; answeredAt?: unknown }): { server_time: string; started_at: string | null; answered_at: string | null } {
  return {
    server_time: jetztDatum().toISOString(),
    started_at: validTimestamp(callRecord.startedAt),
    answered_at: validTimestamp(callRecord.answeredAt),
  };
}

function durationS(callRecord: Pick<Anruf, "answeredAt" | "endedAt">): number {
  const answeredAt = validTimestamp(callRecord.answeredAt);
  if (!answeredAt) return 0;
  const end = callRecord.endedAt ? validTimestamp(callRecord.endedAt) : jetztDatum().toISOString();
  if (!end) return 0;
  return Math.max(0, Math.round((Date.parse(end) - Date.parse(answeredAt)) / MS_PER_SECOND));
}

const RUNNING_STATUSES = new Set(["queued", "dialing", "in_progress"]);

function callSubjectView(call: Pick<Anruf, "to" | "goal">): { to: string | null; objective: string | null } {
  return {
    to: call.to ?? null,
    objective: call.goal ? maskRestrictedText(call.goal) : null,
  };
}

function pickCallStatus(callId: string, call: Anruf, texts: Texte["mcp"]) {
  const visibleLines = RUNNING_STATUSES.has(mapStatus(call))
    ? call.transcript.slice(-LAST_TRANSCRIPT_LINES)
    : [];
  return {
    call_id: callId,
    ...callSubjectView(call),
    ...callOutcomeView(call),
    ...callTimestamps(call),
    duration_s: durationS(call),
    last_transcript_lines: visibleLines.map((transcriptLine) =>
      maskRestrictedText(
        `${transcriptLine.role === "agent" ? texts.roleAgent : texts.roleCounterparty}: ${transcriptLine.text}`,
      ),
    ),
  };
}

const spracheDesAnrufs = (callRecord: Pick<Anruf, "language">): string => callRecord.language ?? STARTSPRACHE;

const callMitStartsprache = (callRecord: Pick<Anruf, "language">) => ({ language: spracheDesAnrufs(callRecord) });

const texteDesAnrufs = (callRecord: Pick<Anruf, "language">) => textePaketFuer(callMitStartsprache(callRecord));

const widgetSpracheMeta = (callRecord: Pick<Anruf, "language">) => ({ [WIDGET_LOCALE_META_KEY]: spracheDesAnrufs(callRecord) });

function datumDesAnrufs(call: Pick<Anruf, "language" | "startedAt">): string {
  const sprache = String(primaryLanguage(spracheDesAnrufs(call)));
  const paket = textePaketFuer({ language: sprache });
  return makeDateFormatter(paket.language === sprache ? paket.dateLocale : sprache)(call.startedAt);
}

function pickCall(call: Anruf): ListeneintragAnsicht {
  const entry: ListeneintragAnsicht = {
    id: call.id,
    direction: call.direction,
    counterparty: (call.direction === "outbound" ? call.to : call.from) ?? null,
    status: mapStatus(call),
    startedAt: datumDesAnrufs(call),
  };
  if (call.summary) entry.summary = maskRestrictedText(call.summary);
  return entry;
}

function callTextLine(entry: ListeneintragAnsicht): string {
  const arrow = entry.direction === "outbound" ? "->" : "<-";
  return `[${entry.id}] ${arrow} ${String(entry.counterparty)} | ${entry.status} | ${entry.startedAt}${entry.summary ? " | " + entry.summary : ""}`;
}

async function callResultReply(callId: string, callRecord: Anruf) {
  const loc = texteDesAnrufs(callRecord);
  const fremderFehlschlag = mapStatus(callRecord) === "failed" ? await fehlschlagSatzFremd(callRecord) : null;
  const texte = fremderFehlschlag === null ? loc.mcp : { ...loc.mcp, callFailedSummary: () => fremderFehlschlag };
  const data = {
    ...pickTranscript(callId, callRecord, texte),
    ...callSubjectView(callRecord),
    next_steps: maskedNextSteps(callRecord.result),
  };
  const text = jsonText({
    result_summary: data.result_summary,
    objective_achieved: data.objective_achieved,
    result_state: data.result_state,
    result_reason: data.result_reason,
    outcome: data.outcome,
    commitments: data.commitments,
    counterparty_commitments: data.counterparty_commitments,
    open_points: data.open_points,
    next_step: data.next_step,
    next_steps: data.next_steps,
  });
  return {
    content: [{ type: "text", text }],
    structuredContent: data,
    _meta: {
      ...widgetSpracheMeta(callRecord),
      ...(await beschriftungenMeta(spracheDesAnrufs(callRecord))),
      transcript: maskedTranscript(callRecord.transcript),
      ...stimmenMeta(callRecord),
    },
  };
}

async function callsListReply(calls: Anruf[], loc: Texte) {
  const entries = calls.map(pickCall);
  const text = entries.length ? entries.map(callTextLine).join("\n") : loc.mcp.emptyCalls;
  return {
    content: [{ type: "text", text }],
    structuredContent: { calls: entries },
    _meta: {
      ...widgetSpracheMeta(calls[0] ?? {}),
      ...(calls[0] ? await beschriftungenMeta(spracheDesAnrufs(calls[0])) : {}),
    },
  };
}

async function callStatusResult({ call }: { call: Abrufer }, callId: string) {
  const callRecord = await call("GET", `/api/calls/${callId}`);
  requireFields(callRecord, { transcript: "array" });
  const data = pickCallStatus(callId, callRecord, texteDesAnrufs(callRecord).mcp);
  return {
    content: [
      {
        type: "text",
        text: jsonText({
          status: data.status,
          duration_s: data.duration_s,
          last_transcript_lines: data.last_transcript_lines,
        }),
      },
    ],
    structuredContent: data,
    _meta: {
      ...widgetSpracheMeta(callRecord),
      ...(await beschriftungenMeta(spracheDesAnrufs(callRecord))),
      ...stimmenMeta(callRecord),
    },
  };
}

export function registerGetCallStatus(ctx: { call: Abrufer; uiTool: WerkzeugRegistrierer }): void {
  ctx.uiTool(
    "get_call_status",
    {
      description: GET_CALL_STATUS_DESCRIPTION,
      annotations: TOOL_ANNOTATIONS.get_call_status,
      inputSchema: callIdInputSchema(),
      outputSchema: CALL_STATUS_OUTPUT,
    },
    async ({ call_id }) => callStatusResult(ctx, call_id),
  );
}

export function registerGetCallResult({ call, uiTool }: { call: Abrufer; uiTool: WerkzeugRegistrierer }): void {
  uiTool(
    "get_call_result",
    {
      description: CALL_RESULT_DESCRIPTION,
      annotations: TOOL_ANNOTATIONS.get_call_result,
      inputSchema: callIdInputSchema(),
      outputSchema: CALL_RESULT_OUTPUT,
    },
    async ({ call_id }) => {
      const callRecord = await call("GET", `/api/calls/${call_id}`);
      if (callRecord.status === ANRUF_AKTIV) return errText(texteDesAnrufs(callRecord).mcp.callStillRunning);
      requireFields(callRecord, { transcript: "array" });
      return callResultReply(call_id, callRecord);
    },
  );
}

export function registerListCalls({ call, loc, enableWidgetUi, uiTool }: {
  call: (method: string, path: string) => Promise<{ calls: Anruf[] }>;
  loc: Texte;
  enableWidgetUi: (widgetId: WidgetId) => Record<string, unknown>;
  uiTool: (name: string, config: Record<string, unknown>, handler: () => Promise<unknown>) => void;
}): void {
  uiTool(
    "list_calls",
    {
      description: LIST_CALLS_DESCRIPTION,
      annotations: TOOL_ANNOTATIONS.list_calls,
      inputSchema: {},
      outputSchema: CALLS_OUTPUT,
      ...enableWidgetUi(WIDGET_CALLS),
    },
    async () => {
      const state = await call("GET", "/api/state");
      requireFields(state, { calls: "array" });
      return callsListReply(state.calls, loc);
    },
  );
}
