import type { Texterzeugung } from "../anrufe/eingang.ts";
import { uiRendererFor } from "../ui/registry.ts";
import { WIDGET_CALL, type WidgetId } from "../ui/widget-catalog.ts";
import { LOCALES } from "../i18n/locales.ts";
import { toolErrorText } from "./fehler.ts";
import { errText, makeDateFormatter } from "./ausgabe.ts";
import { boundedHop, placeCallHop, pollConsultHop } from "./gateway.ts";
import { type ToolErgebnis, type ToolKonfiguration, withOpenAiToolMetadata, widgetResourceOptions } from "./metadaten.ts";

type RessourcenServer = Parameters<NonNullable<ReturnType<typeof uiRendererFor>>["registerResource"]>[0];

interface Server extends RessourcenServer {
  registerTool: (name: string, config: unknown, handler: (...args: never[]) => Promise<unknown>) => unknown;
}

interface Optionen {
  texte?: Texterzeugung;
  identity?: string | null;
  scopedTenant?: string | null;
  consultAllowed?: boolean;
  consultTore?: Record<string, unknown>;
  uiHost?: (Parameters<typeof uiRendererFor>[0] & { chatgptEgress?: unknown }) | null;
}

interface ToolKontext {
  texte: Texterzeugung;
  identity: string | null;
  scopedTenant: string | null;
  consultAllowed: boolean;
  consultTore: Record<string, unknown>;
  begriffe: Record<string, unknown>;
  call: (method: string, path: string, body?: unknown) => Promise<unknown>;
  pollConsult: (path: string) => Promise<unknown>;
  placeCallHopCall: (body: unknown) => Promise<unknown>;
  formatDate: ReturnType<typeof makeDateFormatter>;
  enableWidgetUi: (widgetId: WidgetId) => Record<string, unknown>;
  uiTool: (name: string, config: ToolKonfiguration, handler: (...args: never[]) => Promise<ToolErgebnis>) => unknown;
  callWidgetUi: Record<string, unknown>;
}

export function createToolContext(
  server: Server,
  { texte, identity = null, scopedTenant = null, consultAllowed = false, consultTore = {}, uiHost = null }: Optionen,
  begriffe: Record<string, unknown>,
): ToolKontext {
  if (!texte) throw new Error("createToolContext: texte (Texterzeugung aus start) fehlt");
  const call = (method: string, path: string, body?: unknown) => boundedHop({ method, path, body, identity, scopedTenant });
  const pollConsult = (path: string) => pollConsultHop({ identity, scopedTenant, path });
  const placeCallHopCall = (body: unknown) => placeCallHop({ identity, scopedTenant, body });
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

  const uiTool = (name: string, config: ToolKonfiguration, handler: (...args: never[]) => Promise<ToolErgebnis>) =>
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
