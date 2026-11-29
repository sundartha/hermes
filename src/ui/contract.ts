import { hasWidget, widgetHtml, widgetTitle, widgetVersion } from "./widget-catalog.js";
import { config } from "../config.ts";
import { normalisierterOrigin } from "../middleware.ts";

export const UI_MIME = "text/html;profile=mcp-app";
export const UI_CAPABILITY_KEY = "io.modelcontextprotocol/ui";
export const UI_META_KEY = "ui";

const UI_URI_PREFIX = "ui://hermes/";
export const uiResourceUri = (widgetId: string): string => `${UI_URI_PREFIX}${widgetId}/v${String(widgetVersion(widgetId))}.html`;

interface ClientCapabilities {
  extensions?: Record<string, { mimeTypes?: unknown } | undefined> | undefined;
}

function makeCapabilityDetector(mimeType: string): (clientCapabilities: ClientCapabilities | null | undefined) => boolean {
  return (clientCapabilities: ClientCapabilities | null | undefined): boolean => {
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

type ResourceRegistration = [
  name: string,
  uri: string,
  config: { title: string; mimeType: string },
  read: () => Promise<unknown>,
];

interface ResourceServer {
  registerResource: (...registration: ResourceRegistration) => unknown;
}

interface UiRenderer {
  mimeType: string;
  hasWidget: (widgetId: string) => boolean;
  resourceUri: (widgetId: string) => string;
  registerResource: (
    server: ResourceServer,
    widgetId: string,
    optionen?: { chatgptEgress?: boolean },
  ) => void;
  toolMeta: (widgetId: string) => Record<string, unknown>;
}

export function makeUiRenderer({
  mimeType,
  metaKey,
  buildMeta,
}: {
  mimeType: string;
  metaKey: string;
  buildMeta: (uri: string) => unknown;
}): UiRenderer {
  return {
    mimeType,
    hasWidget: (widgetId) => hasWidget(widgetId),
    resourceUri: (widgetId) => uiResourceUri(widgetId),
    registerResource(server, widgetId, { chatgptEgress = false } = {}) {
      const uri = uiResourceUri(widgetId);
      server.registerResource(
        widgetId,
        uri,
        { title: String(widgetTitle(widgetId)), mimeType },
        () =>
          Promise.resolve({
            contents: [{ uri, mimeType, text: widgetHtml(widgetId), _meta: uiResourceMeta(chatgptEgress) }],
          }),
      );
    },
    toolMeta: (widgetId: string) => ({ [metaKey]: buildMeta(uiResourceUri(widgetId)) }),
  };
}
