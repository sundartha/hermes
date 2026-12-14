import { WIDGET_AGENT_STATUS } from "../ui/adapters/mcp-native.ts";
import { WIDGET_MY_NUMBER, type WidgetId } from "../ui/widget-catalog.ts";
import { jsonText } from "./ausgabe.ts";
import { requireFields } from "./gateway.ts";
import { AGENT_STATUS_OUTPUT, MY_NUMBER_OUTPUT } from "./schemata.ts";
import { AGENT_STATUS_DESCRIPTION, GET_AGENT_NUMBER_DESCRIPTION } from "./beschreibungen.ts";
import { TOOL_ANNOTATIONS } from "./metadaten.ts";
import { MCP_TEXTS } from "../i18n/mcp-texts.ts";

interface Einstellungen {
  allowSummaries?: boolean | undefined;
  allowPersonalData?: boolean | undefined;
  allowBankData?: boolean | undefined;
}

interface Zustand {
  agent: { number?: string | null; owner?: string | null };
  usage: { calls: number; callsThisMonth?: number; planUsagePercent?: number | null };
  settings: Einstellungen;
}

interface StatusTexte {
  number: string;
  owner: string;
  calls: string;
  permissions: string;
  planUsageUnknown: string;
  planUsage: (percent: number) => string;
  permissionsNone: string;
  permissionsAllowed: (items: string[]) => string;
  permissionItems: { summaries: string; personalData: string; bankData: string };
}

interface BerechtigungsNamen {
  summaries: string;
  personalData: string;
  bankData: string;
}

interface Ablage {
  call: (method: string, path: string) => Promise<Zustand>;
  loc: { statusAnsicht: Pick<StatusTexte, "permissionItems" | "permissionsNone" | "permissionsAllowed"> };
  enableWidgetUi: (widget: WidgetId) => Record<string, unknown>;
  uiTool: (name: string, config: Record<string, unknown>, handler: () => Promise<unknown>) => void;
}

function permissionsSummary(settings: Einstellungen, labels: BerechtigungsNamen): string {
  return (
    `${labels.summaries}=${String(settings.allowSummaries)}, ${labels.personalData}=${String(settings.allowPersonalData)}, ` +
    `${labels.bankData}=${String(settings.allowBankData)}`
  );
}

function permissionsSentence(settings: Einstellungen, agentStatusTexts: Ablage["loc"]["statusAnsicht"]): string {
  const items = agentStatusTexts.permissionItems;
  const allowed = [
    settings.allowSummaries === true ? items.summaries : null,
    settings.allowPersonalData === true ? items.personalData : null,
    settings.allowBankData === true ? items.bankData : null,
  ].filter((item) => item !== null);
  return allowed.length === 0 ? agentStatusTexts.permissionsNone : agentStatusTexts.permissionsAllowed(allowed);
}

function pickAgentStatus(state: Zustand, texts: Ablage["loc"]["statusAnsicht"]) {
  return {
    number: state.agent.number ?? null,
    owner: state.agent.owner ?? null,
    calls: state.usage.calls,
    callsThisMonth: state.usage.callsThisMonth ?? 0,
    planUsagePercent: state.usage.planUsagePercent ?? null,
    permissions: permissionsSentence(state.settings, texts),
  };
}

function pickMyNumber(state: Zustand) {
  return { number: state.agent.number ?? null };
}

export function registerGetAgentNumber({ call, enableWidgetUi, uiTool }: Pick<Ablage, "call" | "enableWidgetUi" | "uiTool">): void {
  uiTool(
    "get_agent_number",
    {
      description: GET_AGENT_NUMBER_DESCRIPTION,
      annotations: TOOL_ANNOTATIONS.get_agent_number,
      inputSchema: {},
      outputSchema: MY_NUMBER_OUTPUT,
      ...enableWidgetUi(WIDGET_MY_NUMBER),
    },
    async () => {
      const state = await call("GET", "/api/state");
      requireFields(state, { agent: "object" });
      const data = pickMyNumber(state);
      return {
        content: [{ type: "text", text: jsonText({ number: state.agent.number }) }],
        structuredContent: data,
      };
    },
  );
}

function planUsageLine(percent: number | null, agentStatusTexts: StatusTexte): string {
  return percent === null ? agentStatusTexts.planUsageUnknown : agentStatusTexts.planUsage(percent);
}

export function registerGetAgentStatus({ call, loc, enableWidgetUi, uiTool }: Ablage): void {
  uiTool(
    "get_agent_status",
    {
      description: AGENT_STATUS_DESCRIPTION,
      annotations: TOOL_ANNOTATIONS.get_agent_status,
      inputSchema: {},
      outputSchema: AGENT_STATUS_OUTPUT,
      ...enableWidgetUi(WIDGET_AGENT_STATUS),
    },
    async () => {
      const state = await call("GET", "/api/state");
      requireFields(state, { agent: "object", usage: "object", settings: "object" });
      const data = pickAgentStatus(state, loc.statusAnsicht);
      const agentStatusTexts = MCP_TEXTS.en.agentStatus;
      return {
        content: [
          {
            type: "text",
            text:
              `${agentStatusTexts.number}: ${String(data.number)}\n${agentStatusTexts.owner}: ${String(data.owner)}\n` +
              `${agentStatusTexts.calls}: ${String(data.calls)}\n` +
              `${planUsageLine(data.planUsagePercent, agentStatusTexts)}\n` +
              `${agentStatusTexts.permissions}: ${permissionsSummary(state.settings, MCP_TEXTS.en.permissionLabels)}`,
          },
        ],
        structuredContent: data,
      };
    },
  );
}
