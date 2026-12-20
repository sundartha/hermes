import { ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { hasWidget, widgetHtml, widgetTitle, widgetKennung, type WidgetId } from "./widget-catalog.ts";
import { config } from "../config.ts";
import { normalisierterOrigin } from "../middleware.ts";

export const UI_MIME = "text/html;profile=mcp-app";
export const UI_CAPABILITY_KEY = "io.modelcontextprotocol/ui";
export const UI_META_KEY = "ui";

const UI_URI_PREFIX = "ui://hermes/";
export const uiResourceUri = (widgetId: string): string => {
  const kennung = widgetKennung(widgetId);
  if (kennung === null) throw new Error(`Unbekanntes Widget: ${widgetId}`);
  return `${UI_URI_PREFIX}${widgetId}/${kennung}.html`;
};

interface ClientFaehigkeiten {
  extensions?: Record<string, { mimeTypes?: unknown } | undefined>;
}

interface RessourcenServer {
  registerResource: (
    ...args: [string, string | ResourceTemplate, { title: string; mimeType: string }, (adresse: URL) => Promise<unknown>]
  ) => unknown;
}

interface RendererOptionen {
  mimeType: string;
  metaKey: string;
  buildMeta: (uri: string) => unknown;
}

interface UiRenderer {
  mimeType: string;
  hasWidget: (widgetId: string) => boolean;
  resourceUri: (widgetId: string) => string;
  registerResource: (server: RessourcenServer, widgetId: WidgetId, optionen?: { chatgptEgress?: boolean }) => void;
  toolMeta: (widgetId: string) => Record<string, unknown>;
}

function makeCapabilityDetector(mimeType: string) {
  return (clientCapabilities?: ClientFaehigkeiten) => {
    const mimeTypes = clientCapabilities?.extensions?.[UI_CAPABILITY_KEY]?.mimeTypes;
    return Array.isArray(mimeTypes) && mimeTypes.includes(mimeType);
  };
}

export const capabilityDeclaresUi = makeCapabilityDetector(UI_MIME);

export function uiServerExtension(): Record<string, { mimeTypes: string[] }> {
  return { [UI_CAPABILITY_KEY]: { mimeTypes: [UI_MIME] } };
}

export const UI_CSP = Object.freeze({
  connectDomains: Object.freeze([]),
  resourceDomains: Object.freeze([]),
});

export const OPENAI_WIDGET_DOMAIN_KEY = "openai/widgetDomain";

export function uiResourceMeta(chatgptEgress = false): Record<string, unknown> {
  const origin = normalisierterOrigin(config.server.publicUrl);
  if (!origin) return { ui: { csp: UI_CSP } };
  const ui = chatgptEgress ? { csp: UI_CSP, domain: origin } : { csp: UI_CSP };
  return { ui, [OPENAI_WIDGET_DOMAIN_KEY]: origin };
}

export function makeUiRenderer({ mimeType, metaKey, buildMeta }: RendererOptionen): UiRenderer {
  return {
    mimeType,
    hasWidget: (widgetId: string) => hasWidget(widgetId),
    resourceUri: (widgetId: string) => uiResourceUri(widgetId),
    registerResource(server: RessourcenServer, widgetId: WidgetId, { chatgptEgress = false } = {}) {
      const uri = uiResourceUri(widgetId);
      const beschreibung = { title: widgetTitle(widgetId), mimeType };
      const lesen = (adresse: string) =>
        Promise.resolve({
          contents: [{ uri: adresse, mimeType, text: widgetHtml(widgetId), _meta: uiResourceMeta(chatgptEgress) }],
        });
      server.registerResource(widgetId, uri, beschreibung, () => lesen(uri));
      const jedeKennung = new ResourceTemplate(`${UI_URI_PREFIX}${widgetId}/{kennung}.html`, { list: undefined });
      server.registerResource(widgetId, jedeKennung, beschreibung, (angefragt) => lesen(angefragt.href));
    },
    toolMeta: (widgetId: string) => ({ [metaKey]: buildMeta(uiResourceUri(widgetId)) }),
  };
}
