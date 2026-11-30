import { mcpNativeRenderer } from "./adapters/mcp-native.ts";

export { chatgptEgressStand, isChatGptEgressIp } from "./chatgpt-egress.ts";
export { widgetPins } from "./widget-catalog.js";

export function uiRendererFor(hostHint: { enabled?: boolean } | null | undefined): typeof mcpNativeRenderer | null {
  if (!hostHint?.enabled) return null;
  return mcpNativeRenderer;
}
