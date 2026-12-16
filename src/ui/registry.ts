import { mcpNativeRenderer } from "./adapters/mcp-native.ts";

export { chatgptEgressStand, isChatGptEgressIp } from "./chatgpt-egress.ts";
export { widgetPins } from "./widget-catalog.ts";
export { seiteBauen, widgetSeite } from "./widget-bauen.ts";

export function uiRendererFor(hostHint: { enabled?: boolean } | null | undefined): typeof mcpNativeRenderer | null {
  if (!hostHint?.enabled) return null;
  return mcpNativeRenderer;
}
