import { text, jsonText, errText } from "./ausgabe.ts";
import { toolErrorText } from "./fehler.ts";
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
import { textePaketFuer } from "../i18n/texte-paket.ts";
import { WIDGET_LOCALE_META_KEY, WIDGET_CONTENT_LOCALE_META_KEY } from "../ui/widget-i18n.js";
import { STARTSPRACHE } from "../konfiguration/standardsprache.ts";

interface KontextEmpfangen {
  active?: unknown;
  summary?: unknown;
  key_facts_count?: unknown;
  recipient_relationship?: unknown;
  desired_outcome?: unknown;
}

interface PlaceCallArgumente {
  to?: string;
  language?: string;
  recipient_name?: string;
  opening_sentence?: string;
}

interface Platziert {
  callId: string;
  to?: string | null;
  objective?: string | null;
  startedAt?: string | number | null;
  context_received?: KontextEmpfangen | null;
  deduplicated?: unknown;
}

interface PlaceCallKontext {
  consultAllowed: boolean;
  consultTore: Readonly<Record<string, boolean>>;
  placeCallHopCall: (body: PlaceCallArgumente) => Promise<Platziert>;
  uiTool: (
    name: string,
    config: Record<string, unknown>,
    handler: (args: PlaceCallArgumente) => Promise<unknown>,
  ) => unknown;
  callWidgetUi: Record<string, unknown>;
  begriffe: Parameters<typeof placeCallRequestSchema>[0];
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

function bereinigterName(name: string | undefined): string | null {
  const bereinigt = name?.trim() ?? "";
  return bereinigt === "" ? null : bereinigt;
}

export function registerPlaceCall({
  consultAllowed,
  consultTore,
  placeCallHopCall,
  uiTool,
  callWidgetUi,
  begriffe,
}: PlaceCallKontext): void {
  uiTool(
    "place_call",
    {
      description: placeCallDescription(consultAllowed),
      annotations: TOOL_ANNOTATIONS.place_call,
      inputSchema: placeCallRequestSchema(begriffe),
      outputSchema: CALL_OUTPUT,
      ...callWidgetUi,
    },
    async (args: PlaceCallArgumente) => {
      const startsprache = args.language ?? STARTSPRACHE;
      const loc = textePaketFuer({ language: startsprache });
      let placed: Platziert;
      try {
        placed = await placeCallHopCall(args);
      } catch (err) {
        return errText(toolErrorText(err, loc.mcp));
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
        objective_achieved: null,
        context_received: normalizeContextReceived(placed.context_received),
        deduplicated: !!placed.deduplicated,
      };
      const started = jsonText({ call_id: data.call_id, status: data.status });
      const geschlosseneTore = Object.entries(consultTore)
        .filter(([, offen]) => !offen)
        .map(([tor]) => tor);
      const hinweise = [
        data.deduplicated ? loc.mcp.callAlreadyRunningHint : null,
        consultAllowed ? loc.mcp.consultPermissionHint : null,
        geschlosseneTore.length > 0 ? loc.mcp.consultNotReleasedHint(geschlosseneTore) : null,
      ].filter(Boolean);
      return {
        content: [{ type: "text", text: [started, ...hinweise].join("\n") }],
        structuredContent: data,
        _meta: { [WIDGET_LOCALE_META_KEY]: startsprache, [WIDGET_CONTENT_LOCALE_META_KEY]: startsprache },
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
