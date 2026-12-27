import { maskRestrictedText } from "../sperrdaten/eingang.ts";
import { MCP_TEXTS } from "../i18n/eingang.ts";
import { text } from "./ausgabe.ts";
import { requireFields } from "./gateway.ts";
import { INBOX_OUTPUT, INCLUDE_SEEN_FIELD } from "./schemata.ts";
import { CHECK_INBOX_DESCRIPTION, LIST_ACTION_ITEMS_DESCRIPTION } from "./beschreibungen.ts";
import { TOOL_ANNOTATIONS } from "./metadaten.ts";
import { maskResultCardFields, maskierteGegenseite } from "./anruf-ergebnis.ts";

type Karte = Parameters<typeof maskResultCardFields>[0] & Parameters<typeof maskierteGegenseite>[0];

interface PosteingangEintrag extends Karte {
  call_id: string;
  caller: string;
  started_at?: string | number | null;
  summary: string;
  action_items: string[];
}

interface Aktionspunkt {
  type: string;
  text: string;
  done?: boolean;
}

interface PosteingangTexte {
  inboxSummaryUnavailable: string;
  appointmentPrefix: string;
  emptyInbox: string;
  emptyActionItems: string;
}

interface InboxZeile {
  call_id: string;
  caller: string;
  at: string | null;
  summary: string | null;
  action_items: string[];
}

type Datumsformat = (iso: string | number | Date) => string;

interface PosteingangAbfrage {
  call: (method: string, path: string, body: { include_seen: boolean }) => Promise<{ entries: PosteingangEintrag[]; remaining: number }>;
  formatDate: Datumsformat;
  uiTool: (name: string, config: Record<string, unknown>, handler: (args?: { include_seen?: boolean }) => Promise<unknown>) => void;
}

interface AktionspunkteAbfrage {
  call: (method: string, path: string) => Promise<{ actionItems: Aktionspunkt[] }>;
  uiTool: (name: string, config: Record<string, unknown>, handler: () => Promise<unknown>) => void;
}

function inboxEntryForModel(entry: PosteingangEintrag, formatDate: Datumsformat) {
  const { started_at: startedAt, ...rest } = entry;
  return {
    ...rest,
    ...maskierteGegenseite(rest),
    ...maskResultCardFields(rest),
    at: startedAt ? formatDate(startedAt) : null,
    summary: maskRestrictedText(rest.summary),
    action_items: rest.action_items.map(maskRestrictedText),
  };
}

function inboxTextLine(entry: InboxZeile, texts: PosteingangTexte): string {
  const summaryText = entry.summary ?? texts.inboxSummaryUnavailable;
  const actions = entry.action_items.map((item: string) => `\n  - ${item}`).join("");
  return `[${entry.call_id}] ${entry.caller} | ${String(entry.at)} | ${summaryText}${actions}`;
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
      inputSchema: { include_seen: INCLUDE_SEEN_FIELD },
      outputSchema: INBOX_OUTPUT,
    },
    async ({ include_seen: includeSeen = false } = {}) => {
      const polled = await call("POST", "/api/inbox/poll", { include_seen: includeSeen });
      requireFields(polled, { entries: "array", remaining: "number" });
      const entries = polled.entries.map((entry) => inboxEntryForModel(entry, formatDate));
      const txt = entries.length
        ? entries.map((entry) => inboxTextLine(entry, MCP_TEXTS.en)).join("\n")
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
