import { uiRendererFor } from "../ui/registry.ts";
import { WIDGET_CALL, type WidgetId } from "../ui/widget-catalog.ts";
import { localeFor } from "../i18n/locales.ts";
import { toolErrorText } from "./fehler.ts";
import { errText, makeDateFormatter } from "./ausgabe.ts";
import { boundedHop, placeCallHop, pollConsultHop } from "./gateway.ts";
import { type ToolErgebnis, type ToolKonfiguration, withOpenAiToolMetadata, widgetResourceOptions, withWidgetLocale } from "./metadaten.ts";

interface Server {
  registerTool: (name: string, config: unknown, handler: (...args: never[]) => Promise<unknown>) => unknown;
  registerResource: (...args: [string, string, { title: string; mimeType: string }, () => Promise<unknown>]) => unknown;
}

interface Optionen {
  identity?: string | null;
  scopedTenant?: string | null;
  consultAllowed?: boolean;
  consultTore?: Record<string, unknown>;
  uiHost?: (Parameters<typeof uiRendererFor>[0] & { chatgptEgress?: unknown }) | null;
  language?: string | null;
}

interface ToolKontext {
  identity: string | null;
  scopedTenant: string | null;
  consultAllowed: boolean;
  consultTore: Record<string, unknown>;
  begriffe: Record<string, unknown>;
  call: (method: string, path: string, body?: unknown) => Promise<unknown>;
  pollConsult: (path: string) => Promise<unknown>;
  placeCallHopCall: (body: unknown) => Promise<unknown>;
  loc: ReturnType<typeof localeFor>;
  formatDate: ReturnType<typeof makeDateFormatter>;
  enableWidgetUi: (widgetId: WidgetId) => Record<string, unknown>;
  uiTool: (name: string, config: ToolKonfiguration, handler: (...args: never[]) => Promise<ToolErgebnis>) => unknown;
  callWidgetUi: Record<string, unknown>;
}

export function createToolContext(
  server: Server,
  { identity = null, scopedTenant = null, consultAllowed = false, consultTore = {}, uiHost = null, language = null }: Optionen,
  begriffe: Record<string, unknown>,
): ToolKontext {
  const call = (method: string, path: string, body?: unknown) => boundedHop({ method, path, body, identity, scopedTenant });
  const pollConsult = (path: string) => pollConsultHop({ identity, scopedTenant, path });
  const placeCallHopCall = (body: unknown) => placeCallHop({ identity, scopedTenant, body });
  const loc = localeFor(language);
  const formatDate = makeDateFormatter(loc.dateLocale);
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
        return errText(toolErrorText(err, loc.mcp));
      }
    };

  const uiTool = (name: string, config: ToolKonfiguration, handler: (...args: never[]) => Promise<ToolErgebnis>) =>
    server.registerTool(
      name,
      withOpenAiToolMetadata(name, config),
      wrapHandler(withWidgetLocale(config, handler, loc.language)),
    );

  return {
    identity,
    scopedTenant,
    consultAllowed,
    consultTore,
    begriffe,
    call,
    pollConsult,
    placeCallHopCall,
    loc,
    formatDate,
    enableWidgetUi,
    uiTool,
    callWidgetUi: enableWidgetUi(WIDGET_CALL),
  };
}
