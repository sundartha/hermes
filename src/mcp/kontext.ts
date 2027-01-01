import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Texterzeugung } from "../anrufe/eingang.ts";
import { uiRendererFor } from "../ui/registry.ts";
import { WIDGET_CALL, type WidgetId } from "../ui/widget-catalog.ts";
import { LOCALES } from "../i18n/eingang.ts";
import { toolErrorText } from "./fehler.ts";
import { errText, makeDateFormatter } from "./ausgabe.ts";
import { boundedHop, placeCallHop, pollConsultHop } from "./gateway.ts";
import { type ToolKonfiguration, withOpenAiToolMetadata, widgetResourceOptions } from "./metadaten.ts";

type RessourcenServer = Parameters<NonNullable<ReturnType<typeof uiRendererFor>>["registerResource"]>[0];

export interface WerkzeugServer extends RessourcenServer {
  registerTool: (name: string, config: ToolKonfiguration, handler: (...args: never[]) => Promise<unknown>) => unknown;
}

export const alsWerkzeugServer = (server: McpServer): WerkzeugServer => z.custom<WerkzeugServer>().parse(server);

export interface Werkzeugoptionen {
  texte?: Texterzeugung;
  identity?: string | null;
  scopedTenant?: string | null;
  consultAllowed?: boolean;
  consultTore?: Readonly<Record<string, boolean>>;
  uiHost?: (Parameters<typeof uiRendererFor>[0] & { chatgptEgress?: unknown }) | null;
}

interface ToolKontext<Begriffe> {
  texte: Texterzeugung;
  identity: string | null;
  scopedTenant: string | null;
  consultAllowed: boolean;
  consultTore: Readonly<Record<string, boolean>>;
  begriffe: Begriffe;
  call: <T>(method: string, path: string, body?: unknown) => Promise<T>;
  pollConsult: <T>(path: string) => Promise<T>;
  placeCallHopCall: <T>(body: unknown) => Promise<T>;
  formatDate: ReturnType<typeof makeDateFormatter>;
  enableWidgetUi: (widgetId: WidgetId) => Record<string, unknown>;
  uiTool: (name: string, config: ToolKonfiguration, handler: (...args: never[]) => Promise<unknown>) => unknown;
  callWidgetUi: Record<string, unknown>;
}

export function createToolContext<Begriffe>(
  server: WerkzeugServer,
  { texte, identity = null, scopedTenant = null, consultAllowed = false, consultTore = {}, uiHost = null }: Werkzeugoptionen,
  begriffe: Begriffe,
): ToolKontext<Begriffe> {
  if (!texte) throw new Error("createToolContext: texte (Texterzeugung aus start) fehlt");
  const call = async <T>(method: string, path: string, body?: unknown) =>
    z.custom<T>().parse(await boundedHop({ method, path, body, identity, scopedTenant }));
  const pollConsult = async <T>(path: string) => z.custom<T>().parse(await pollConsultHop({ identity, scopedTenant, path }));
  const placeCallHopCall = async <T>(body: unknown) => z.custom<T>().parse(await placeCallHop({ identity, scopedTenant, body }));
  const formatDate = makeDateFormatter(LOCALES.en.dateLocale);
  const uiRenderer = uiRendererFor(uiHost);

  const enableWidgetUi = (widgetId: WidgetId) => {
    if (!uiRenderer?.hasWidget(widgetId)) return {};
    uiRenderer.registerResource(server, widgetId, widgetResourceOptions(uiHost));
    return { _meta: uiRenderer.toolMeta(widgetId) };
  };

  const wrapHandler =
    <A extends unknown[], R>(handler: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      try {
        return await handler(...args);
      } catch (err) {
        return errText(toolErrorText(err));
      }
    };

  const uiTool = (name: string, config: ToolKonfiguration, handler: (...args: never[]) => Promise<unknown>) =>
    server.registerTool(
      name,
      withOpenAiToolMetadata(name, config),
      wrapHandler(handler),
    );

  return {
    texte,
    identity,
    scopedTenant,
    consultAllowed,
    consultTore,
    begriffe,
    call,
    pollConsult,
    placeCallHopCall,
    formatDate,
    enableWidgetUi,
    uiTool,
    callWidgetUi: enableWidgetUi(WIDGET_CALL),
  };
}
