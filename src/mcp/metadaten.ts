import { UI_META_KEY } from "../ui/contract.ts";
import { WIDGET_LABELS_META_KEY, WIDGET_LOCALE_META_KEY } from "../ui/widget-i18n.js";
import { beschriftungenMeta } from "./widget-beschriftungen.ts";

interface WidgetMeta {
  ui?: { resourceUri?: string | undefined } | undefined;
}

type MetaBlock = WidgetMeta & Record<string, unknown>;

export interface ToolKonfiguration {
  annotations?: { title?: string | undefined } | undefined;
  _meta?: MetaBlock | undefined;
}

export interface ToolErgebnis {
  isError?: boolean | undefined;
  _meta?: MetaBlock | undefined;
  [feld: string]: unknown;
}

interface Einblendung {
  invoking: string;
  invoked: string;
}

export const TOOL_ANNOTATIONS = {
  place_call: {
    title: "Place a phone call",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  await_call_event: {
    title: "Wait for call update",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  answer_consult: {
    title: "Answer call question",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  get_call_status: {
    title: "Get call status",
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  get_call_result: {
    title: "Get call result",
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  cancel_call: {
    title: "Cancel a call",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  get_agent_number: {
    title: "Agent phone number",
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  list_calls: {
    title: "List calls",
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  check_inbox: {
    title: "Check inbox",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  list_action_items: {
    title: "List action items",
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
  get_agent_status: {
    title: "Get agent status",
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
  },
};

const OPENAI_INVOKING_KEY = "openai/toolInvocation/invoking";
const OPENAI_INVOKED_KEY = "openai/toolInvocation/invoked";
const TOOL_INVOCATION_STATUS: Readonly<Record<string, Einblendung>> = {
  place_call: { invoking: "Placing the call", invoked: "Call started" },
  await_call_event: {
    invoking: "Waiting for the next call event",
    invoked: "Call event received",
  },
  answer_consult: {
    invoking: "Sending your answer to the agent",
    invoked: "Answer delivered",
  },
  get_call_status: { invoking: "Checking the call status", invoked: "Call status read" },
  get_call_result: { invoking: "Reading the call result", invoked: "Call result read" },
  cancel_call: { invoking: "Cancelling the call", invoked: "Cancellation requested" },
  get_agent_number: { invoking: "Looking up the agent number", invoked: "Agent number read" },
  list_calls: { invoking: "Listing recent calls", invoked: "Recent calls listed" },
  check_inbox: { invoking: "Checking the call inbox", invoked: "Inbox checked" },
  list_action_items: {
    invoking: "Listing open action items",
    invoked: "Action items listed",
  },
  get_agent_status: { invoking: "Checking the agent status", invoked: "Agent status read" },
};

export const withOpenAiToolMetadata = <K extends ToolKonfiguration>(
  name: string,
  config: K,
): K & { title: string | undefined; _meta: MetaBlock } => {
  const status = TOOL_INVOCATION_STATUS[name];
  const statusMeta = status
    ? { [OPENAI_INVOKING_KEY]: status.invoking, [OPENAI_INVOKED_KEY]: status.invoked }
    : {};
  return {
    ...config,
    title: config.annotations?.title,
    _meta: { ...statusMeta, ...config._meta },
  };
};

export function widgetResourceOptions(uiHost: { chatgptEgress?: unknown } | null): { chatgptEgress: boolean } {
  return { chatgptEgress: uiHost?.chatgptEgress === true };
}

export function withWidgetLocale<A extends unknown[], R extends ToolErgebnis>(
  config: ToolKonfiguration,
  handler: (...args: A) => Promise<R>,
  language: string,
): (...args: A) => Promise<R> {
  const resourceUri = config._meta?.[UI_META_KEY]?.resourceUri;
  if (!resourceUri) return handler;
  const tenantMeta = { [WIDGET_LOCALE_META_KEY]: language };
  return async (...args: A) => {
    const result = await handler(...args);
    if (result.isError) return result;
    const meta: Record<string, unknown> = { ...tenantMeta, ...result._meta };
    if (meta[WIDGET_LABELS_META_KEY]) return { ...result, _meta: meta };
    const labels = await beschriftungenMeta(meta[WIDGET_LOCALE_META_KEY]);
    return { ...result, _meta: { ...labels, ...meta } };
  };
}
