import { ListToolsRequestSchema, type ListToolsRequest, type ListToolsResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { config } from "../config.ts";
import { OAUTH_SCOPES } from "../kundenkonto/eingang.ts";
import { umhuelleSdkHandler, type SdkServer } from "./sdk-handler.ts";

type Schemata = readonly Readonly<{ type: string; scopes?: readonly string[] }>[];

const TOOL_SECURITY_SCHEMES = Object.freeze([
  Object.freeze({ type: "oauth2", scopes: OAUTH_SCOPES }),
]);

const NOAUTH_TOOL_SECURITY_SCHEMES = Object.freeze([Object.freeze({ type: "noauth" })]);

function activeSecuritySchemes(mcpAuthMode: string): Schemata | null {
  if (mcpAuthMode === "oauth") return TOOL_SECURITY_SCHEMES;
  if (mcpAuthMode === "off") return NOAUTH_TOOL_SECURITY_SCHEMES;
  return null;
}

const mitSecuritySchemes = (tool: Tool, schemes: Schemata | null): Tool & { securitySchemes?: Schemata } => (schemes ? { ...tool, securitySchemes: schemes } : tool);

export function applyToolSecuritySchemes(server: SdkServer, mcpAuthMode: string = config.auth.mcpAuth): void {
  const schemes = activeSecuritySchemes(mcpAuthMode);
  umhuelleSdkHandler(server, {
    methode: "tools/list",
    schema: ListToolsRequestSchema,
    umhuelle: (original: (anfrage: ListToolsRequest, extra: unknown) => Promise<ListToolsResult>) => async (request, extra) => {
      const ergebnis = await original(request, extra);
      return { ...ergebnis, tools: ergebnis.tools.map((tool) => mitSecuritySchemes(tool, schemes)) };
    },
  });
}
