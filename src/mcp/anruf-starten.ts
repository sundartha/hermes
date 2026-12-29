import { text, jsonText, errText } from "./ausgabe.ts";
import type { Texterzeugung } from "../anrufe/eingang.ts";
import { anzeigeSpracheMeta } from "./widget-beschriftungen.ts";
import { ToolError, feld, toolErrorText } from "./fehler.ts";
import { requireFields } from "./gateway.ts";
import {
  CALL_OUTPUT,
  placeCallRequestSchema,
  callIdInputSchema,
} from "./schemata.ts";
import {
  placeCallDescription,
  CANCEL_CALL_DESCRIPTION,
} from "./beschreibungen.ts";
import { TOOL_ANNOTATIONS } from "./metadaten.ts";
import { callTimestamps } from "./anruf-lesen.ts";
import { MCP_ERROR_CODE, MCP_TEXTS } from "../i18n/eingang.ts";

interface KontextEmpfangen {
  active?: unknown;
  summary?: unknown;
  key_facts_count?: unknown;
  recipient_relationship?: unknown;
  desired_outcome?: unknown;
}

interface PlaceCallArgumente {
  to?: string;
  language: string;
  recipient_name?: string;
  opening_sentence: string;
}

interface Platziert {
  callId: string;
  to?: string | null;
  objective?: string | null;
  startedAt?: string | number | null;
  context_received?: KontextEmpfangen | null;
  deduplicated?: unknown;
  minutenfaktor?: number | null;
  hoechstminuten?: number | null;
}

interface PlaceCallKontext {
  texte: Texterzeugung;
  consultAllowed: boolean;
  consultTore: Readonly<Record<string, boolean>>;
  call: (method: string, path: string) => Promise<unknown>;
  placeCallHopCall: (body: PlaceCallArgumente) => Promise<Platziert>;
  uiTool: (
    name: string,
    config: Record<string, unknown>,
    handler: (args: PlaceCallArgumente) => Promise<unknown>,
  ) => unknown;
  callWidgetUi: Record<string, unknown>;
}

interface CancelCallKontext {
  call: (method: string, path: string) => Promise<unknown>;
  uiTool: (
    name: string,
    config: Record<string, unknown>,
    handler: (args: { call_id: string }) => Promise<unknown>,
  ) => unknown;
}

function normalizeContextReceived(cr: KontextEmpfangen | null | undefined) {
  return {
    active: !!cr?.active,
    summary: !!cr?.summary,
    key_facts_count: typeof cr?.key_facts_count === "number" ? cr.key_facts_count : 0,
    recipient_relationship: !!cr?.recipient_relationship,
    desired_outcome: !!cr?.desired_outcome,
  };
}

function verbrauchsHinweis(faktor: number | null, hoechstminuten: number | null): string | null {
  if (faktor === null || hoechstminuten === null || faktor <= 1) return null;
  return MCP_TEXTS.en.planMinutesHint(faktor, hoechstminuten);
}

function bereinigterName(name: string | undefined): string | null {
  const bereinigt = name?.trim() ?? "";
  return bereinigt === "" ? null : bereinigt;
}

const GRUENDE_BEI_FEHLENDEM_TARIF: ReadonlySet<unknown> = new Set(["kyc", "abo", "allowlist"]);

async function mitFehlendemTarif(err: unknown, call: PlaceCallKontext["call"]): Promise<unknown> {
  if (!GRUENDE_BEI_FEHLENDEM_TARIF.has(feld(err, "reason"))) return err;
  try {
    const zustand = await call("GET", "/api/state");
    return feld(zustand, "tarifFehlt") === true ? new ToolError(MCP_ERROR_CODE.NO_PLAN) : err;
  } catch (lesefehler) {
    console.warn("[mcp] Tarifstand nach abgelehntem Anruf nicht lesbar:", feld(lesefehler, "message"));
    return err;
  }
}

export function registerPlaceCall({
  texte,
  consultAllowed,
  consultTore,
  call,
  placeCallHopCall,
  uiTool,
  callWidgetUi,
}: PlaceCallKontext): void {
  uiTool(
    "place_call",
    {
      description: placeCallDescription(consultAllowed),
      annotations: TOOL_ANNOTATIONS.place_call,
      inputSchema: placeCallRequestSchema(),
      outputSchema: CALL_OUTPUT,
      ...callWidgetUi,
    },
    async (args: PlaceCallArgumente) => {
      let placed: Platziert;
      try {
        placed = await placeCallHopCall(args);
      } catch (err) {
        return errText(toolErrorText(await mitFehlendemTarif(err, call)));
      }
      requireFields(placed, { callId: "string" });
      const data = {
        call_id: placed.callId,
        status: "dialing",
        to: placed.to ?? null,
        objective: placed.objective ?? null,
        recipient_name: bereinigterName(args.recipient_name),
        ...callTimestamps({ startedAt: placed.startedAt }),
        duration_s: 0,
        last_transcript_lines: [],
        failure_reason: null,
        result_summary: null,
        context_received: normalizeContextReceived(placed.context_received),
        deduplicated: !!placed.deduplicated,
        plan_minutes_per_call_minute: placed.minutenfaktor ?? null,
        max_call_minutes: placed.hoechstminuten ?? null,
      };
      const started = jsonText({
        call_id: data.call_id,
        status: data.status,
        plan_minutes_per_call_minute: data.plan_minutes_per_call_minute,
        max_call_minutes: data.max_call_minutes,
      });
      const geschlosseneTore = Object.entries(consultTore)
        .filter(([, offen]) => !offen)
        .map(([tor]) => tor);
      const hinweise = [
        data.deduplicated ? MCP_TEXTS.en.callAlreadyRunningHint : null,
        verbrauchsHinweis(data.plan_minutes_per_call_minute, data.max_call_minutes),
        consultAllowed ? MCP_TEXTS.en.consultPermissionHint : null,
        geschlosseneTore.length > 0 ? MCP_TEXTS.en.consultNotReleasedHint(geschlosseneTore) : null,
      ].filter(Boolean);
      return {
        content: [{ type: "text", text: [started, ...hinweise].join("\n") }],
        structuredContent: data,
        _meta: await anzeigeSpracheMeta(texte, args.language),
      };
    },
  );
}

export function registerCancelCall({ call, uiTool }: CancelCallKontext): void {
  uiTool(
    "cancel_call",
    {
      description: CANCEL_CALL_DESCRIPTION,
      annotations: TOOL_ANNOTATIONS.cancel_call,
      inputSchema: callIdInputSchema(),
    },
    async ({ call_id }: { call_id: string }) => text(await call("POST", `/api/calls/${call_id}/cancel`)),
  );
}
