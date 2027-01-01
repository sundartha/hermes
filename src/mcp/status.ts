import { WIDGET_AGENT_STATUS, WIDGET_MY_NUMBER, type WidgetId } from "../ui/widget-catalog.ts";
import { jsonText } from "./ausgabe.ts";
import { requireFields } from "./gateway.ts";
import { AGENT_STATUS_OUTPUT, MY_NUMBER_OUTPUT, anzeigeInputSchema } from "./schemata.ts";
import { AGENT_STATUS_DESCRIPTION, GET_AGENT_NUMBER_DESCRIPTION } from "./beschreibungen.ts";
import { TOOL_ANNOTATIONS } from "./metadaten.ts";
import { MCP_TEXTS, kundentext, type Textpaket, spracheVon } from "../i18n/eingang.ts";
import type { Kundeneinstellungen } from "../begriffe/eingang.ts";
import type { Bestand, Texterzeugung } from "../anrufe/eingang.ts";
import { anzeigeSpracheMeta } from "./widget-beschriftungen.ts";

type Einstellungen = Partial<Pick<Kundeneinstellungen, "allowSummaries" | "allowPersonalData" | "allowBankData">>;

interface Zustand {
  agent: { number?: string | null; owner?: string | null; numberStatusText?: string };
  usage: { calls: number; callsThisMonth?: number; planUsagePercent?: number | null };
  settings: Einstellungen;
  statusLine: string;
  portalUrl: string;
  tarifFehlt?: boolean;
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
  texte: Texterzeugung;
  call: (method: string, path: string) => Promise<Zustand>;
  enableWidgetUi: (widget: WidgetId) => Record<string, unknown>;
  uiTool: (name: string, config: Record<string, unknown>, handler: (args: { language: string }) => Promise<unknown>) => void;
}

function permissionsSummary(settings: Einstellungen, labels: BerechtigungsNamen): string {
  return (
    `${labels.summaries}=${String(settings.allowSummaries)}, ${labels.personalData}=${String(settings.allowPersonalData)}, ` +
    `${labels.bankData}=${String(settings.allowBankData)}`
  );
}

function permissionsSentence(settings: Einstellungen, agentStatusTexts: Textpaket["statusAnsicht"]): string {
  const items = agentStatusTexts.permissionItems;
  const allowed = [
    settings.allowSummaries === true ? items.summaries : null,
    settings.allowPersonalData === true ? items.personalData : null,
    settings.allowBankData === true ? items.bankData : null,
  ].filter((item) => item !== null);
  return allowed.length === 0 ? agentStatusTexts.permissionsNone : agentStatusTexts.permissionsAllowed(allowed);
}

const JA_NEIN = [false, true];
const ALLE_EINSTELLUNGEN: Einstellungen[] = JA_NEIN.flatMap((allowSummaries) =>
  JA_NEIN.flatMap((allowPersonalData) => JA_NEIN.map((allowBankData) => ({ allowSummaries, allowPersonalData, allowBankData }))),
);

const BERECHTIGUNGS_BESTAND: Bestand = {
  name: "berechtigungen",
  schluessel: ALLE_EINSTELLUNGEN.map((settings) =>
    permissionsSentence(settings, kundentext("en", (paket) => paket.statusAnsicht)),
  ),
};

function berechtigungsSatz(texte: Texterzeugung, settings: Einstellungen, language: string): Promise<string> {
  return kundentext(spracheVon(language), (paket) => permissionsSentence(settings, paket.statusAnsicht), {
    bestand: BERECHTIGUNGS_BESTAND,
    fremdeTexte: texte.texteFuer,
  });
}

async function widgetMeta(texte: Texterzeugung, widget: Record<string, unknown>, language: string) {
  return widget["_meta"] ? { _meta: await anzeigeSpracheMeta(texte, language) } : {};
}

function pickAgentStatus(state: Zustand, permissions: string) {
  return {
    number: state.agent.number ?? null,
    owner: state.agent.owner ?? null,
    calls: state.usage.calls,
    callsThisMonth: state.usage.callsThisMonth ?? 0,
    planUsagePercent: state.usage.planUsagePercent ?? null,
    permissions,
    statusLine: state.statusLine,
    portalUrl: state.portalUrl,
    numberStatusText: state.agent.numberStatusText ?? "",
  };
}

function pickMyNumber(state: Zustand) {
  return { number: state.agent.number ?? null, numberStatusText: state.agent.numberStatusText ?? "" };
}

function nummerText(data: ReturnType<typeof pickMyNumber>, tarifFehlt: boolean | undefined): string {
  const hinweisNoetig = tarifFehlt === true && !data.number && !data.numberStatusText;
  return hinweisNoetig ? `${jsonText(data)}\n${MCP_TEXTS.en.noNumberWithoutPlan}` : jsonText(data);
}

export function registerGetAgentNumber({ texte, call, enableWidgetUi, uiTool }: Ablage): void {
  const widget = enableWidgetUi(WIDGET_MY_NUMBER);
  uiTool(
    "get_agent_number",
    {
      description: GET_AGENT_NUMBER_DESCRIPTION,
      annotations: TOOL_ANNOTATIONS.get_agent_number,
      inputSchema: anzeigeInputSchema(),
      outputSchema: MY_NUMBER_OUTPUT,
      ...widget,
    },
    async ({ language }) => {
      const state = await call("GET", `/api/state?language=${encodeURIComponent(language)}`);
      requireFields(state, { agent: "object" });
      const data = pickMyNumber(state);
      return {
        content: [{ type: "text", text: nummerText(data, state.tarifFehlt) }],
        structuredContent: data,
        ...(await widgetMeta(texte, widget, language)),
      };
    },
  );
}

function planUsageLine(percent: number | null, agentStatusTexts: StatusTexte): string {
  return percent === null ? agentStatusTexts.planUsageUnknown : agentStatusTexts.planUsage(percent);
}

export function registerGetAgentStatus({ texte, call, enableWidgetUi, uiTool }: Ablage): void {
  const widget = enableWidgetUi(WIDGET_AGENT_STATUS);
  uiTool(
    "get_agent_status",
    {
      description: AGENT_STATUS_DESCRIPTION,
      annotations: TOOL_ANNOTATIONS.get_agent_status,
      inputSchema: anzeigeInputSchema(),
      outputSchema: AGENT_STATUS_OUTPUT,
      ...widget,
    },
    async ({ language }) => {
      const state = await call("GET", `/api/state?language=${encodeURIComponent(language)}`);
      requireFields(state, { agent: "object", usage: "object", settings: "object", statusLine: "string", portalUrl: "string" });
      const data = pickAgentStatus(state, await berechtigungsSatz(texte, state.settings, language));
      const agentStatusTexts = MCP_TEXTS.en.agentStatus;
      return {
        content: [
          {
            type: "text",
            text:
              `${agentStatusTexts.number}: ${String(data.number)}\n${agentStatusTexts.owner}: ${String(data.owner)}\n` +
              `${agentStatusTexts.calls}: ${String(data.calls)}\n` +
              `${planUsageLine(data.planUsagePercent, agentStatusTexts)}\n` +
              `${agentStatusTexts.permissions}: ${permissionsSummary(state.settings, MCP_TEXTS.en.permissionLabels)}\n` +
              `${data.numberStatusText ? `${data.numberStatusText}\n` : ""}${data.statusLine}\n${data.portalUrl}`,
          },
        ],
        structuredContent: data,
        ...(await widgetMeta(texte, widget, language)),
      };
    },
  );
}
