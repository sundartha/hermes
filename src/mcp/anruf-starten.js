import { text, jsonText, errText } from "./ausgabe.ts";
import { toolErrorText } from "./fehler.ts";
import { requireFields } from "./gateway.js";
import {
  CALL_OUTPUT,
  placeCallRequestSchema,
  callIdInputSchema,
} from "./schemata.js";
import {
  placeCallDescription,
  CANCEL_CALL_DESCRIPTION,
} from "./beschreibungen.ts";
import { TOOL_ANNOTATIONS } from "./metadaten.js";
import { callTimestamps } from "./anruf-lesen.js";
import { textePaketFuer } from "../i18n/texte-paket.ts";
import { WIDGET_LOCALE_META_KEY, WIDGET_CONTENT_LOCALE_META_KEY } from "../ui/widget-i18n.js";
import { STARTSPRACHE } from "../konfiguration/standardsprache.ts";

function normalizeContextReceived(cr) {
  return {
    active: !!cr?.active,
    summary: !!cr?.summary,
    key_facts_count: typeof cr?.key_facts_count === "number" ? cr.key_facts_count : 0,
    recipient_relationship: !!cr?.recipient_relationship,
    desired_outcome: !!cr?.desired_outcome,
  };
}

function bereinigterName(name) {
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
}) {
  uiTool(
    "place_call",
    {
      description: placeCallDescription(consultAllowed),
      annotations: TOOL_ANNOTATIONS.place_call,
      inputSchema: placeCallRequestSchema(begriffe),
      outputSchema: CALL_OUTPUT,
      ...callWidgetUi,
    },
    async (args) => {
      const startsprache = args.language ?? STARTSPRACHE;
      const loc = textePaketFuer({ language: startsprache });
      let placed;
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

export function registerCancelCall({ call, uiTool }) {
  uiTool(
    "cancel_call",
    {
      description: CANCEL_CALL_DESCRIPTION,
      annotations: TOOL_ANNOTATIONS.cancel_call,
      inputSchema: callIdInputSchema(),
    },
    async ({ call_id }) => text(await call("POST", `/api/calls/${call_id}/cancel`)),
  );
}
