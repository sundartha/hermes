import type { ErgebnisAnsicht } from "../begriffe/eingang.ts";
import { maskRestrictedText } from "../sperrdaten/eingang.ts";
import { MCP_TEXTS, RUECKFALL_SPRACHE } from "../i18n/eingang.ts";
import { text } from "./ausgabe.ts";
import { requireFields } from "./gateway.ts";
import { checkInboxInputSchema, INBOX_OUTPUT } from "./schemata.ts";
import { CHECK_INBOX_DESCRIPTION, LIST_ACTION_ITEMS_DESCRIPTION } from "./beschreibungen.ts";
import { TOOL_ANNOTATIONS } from "./metadaten.ts";
import { ergebnisZeile, maskiereErgebnis } from "./anruf-ergebnis.ts";

interface PosteingangEintrag extends ErgebnisAnsicht {
  call_id: string;
  caller: string;
  started_at?: string | number | null;
  action_items: string[];
  action_required: boolean;
}

interface Aktionspunkt {
  type: string;
  text: string;
  done?: boolean;
}

interface PosteingangTexte {
  appointmentPrefix: string;
  emptyInbox: string;
  emptyActionItems: string;
}

interface InboxZeile extends ErgebnisAnsicht {
  call_id: string;
  caller: string;
  at: string | null;
}

type Datumsformat = (iso: string | number | Date) => string;

interface PosteingangArgumente {
  include_seen?: boolean;
  language?: string;
}

interface PosteingangAbfrage {
  call: (method: string, path: string, body: Required<PosteingangArgumente>) => Promise<{ entries: PosteingangEintrag[]; remaining: number }>;
  formatDate: Datumsformat;
  uiTool: (name: string, config: Record<string, unknown>, handler: (args?: PosteingangArgumente) => Promise<unknown>) => void;
}

interface AktionspunkteAbfrage {
  call: (method: string, path: string) => Promise<{ actionItems: Aktionspunkt[] }>;
  uiTool: (name: string, config: Record<string, unknown>, handler: () => Promise<unknown>) => void;
}

function inboxEntryForModel(entry: PosteingangEintrag, formatDate: Datumsformat) {
  const { started_at: startedAt, ...rest } = entry;
  return {
    ...rest,
    ...maskiereErgebnis(rest),
    at: startedAt ? formatDate(startedAt) : null,
    action_items: rest.action_items.map(maskRestrictedText),
  };
}

function inboxTextLine(entry: InboxZeile): string {
  const ergebnis = ergebnisZeile(entry);
  return `[${entry.call_id}] ${entry.caller} | ${String(entry.at)}${ergebnis ? ` | ${ergebnis}` : ""}`;
}

function actionItemsText(items: Aktionspunkt[], texts: PosteingangTexte): string {
  return items
    .map(
      (item) =>
        `${item.type === "appointment" ? texts.appointmentPrefix : ""}${maskRestrictedText(item.text)}`,
    )
    .join("\n");
}

export function registerCheckInbox({ call, formatDate, uiTool }: PosteingangAbfrage): void {
  uiTool(
    "check_inbox",
    {
      description: CHECK_INBOX_DESCRIPTION,
      annotations: TOOL_ANNOTATIONS.check_inbox,
      inputSchema: checkInboxInputSchema(),
      outputSchema: INBOX_OUTPUT,
    },
    async ({ include_seen: includeSeen = false, language = RUECKFALL_SPRACHE } = {}) => {
      const polled = await call("POST", "/api/inbox/poll", { include_seen: includeSeen, language });
      requireFields(polled, { entries: "array", remaining: "number" });
      const entries = polled.entries.map((entry) => inboxEntryForModel(entry, formatDate));
      const txt = entries.length
        ? entries.map(inboxTextLine).join("\n")
        : MCP_TEXTS.en.emptyInbox;
      return {
        content: [{ type: "text", text: txt }],
        structuredContent: { entries, remaining: polled.remaining },
      };
    },
  );
}

export function registerListActionItems({ call, uiTool }: AktionspunkteAbfrage): void {
  uiTool(
    "list_action_items",
    {
      description: LIST_ACTION_ITEMS_DESCRIPTION,
      annotations: TOOL_ANNOTATIONS.list_action_items,
      inputSchema: {},
    },
    async () => {
      const state = await call("GET", "/api/state");
      requireFields(state, { actionItems: "array" });
      const open = state.actionItems.filter((item) => !item.done);
      return open.length ? text(actionItemsText(open, MCP_TEXTS.en)) : text(MCP_TEXTS.en.emptyActionItems);
    },
  );
}
