import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { config } from "../config.ts";
import { OAUTH_SCOPES } from "../kundenkonto/eingang.ts";
import { umhuelleSdkHandler } from "./sdk-handler.ts";

const TOOL_SECURITY_SCHEMES = Object.freeze([
  Object.freeze({ type: "oauth2", scopes: OAUTH_SCOPES }),
]);

const NOAUTH_TOOL_SECURITY_SCHEMES = Object.freeze([Object.freeze({ type: "noauth" })]);

function activeSecuritySchemes(mcpAuthMode) {
  if (mcpAuthMode === "oauth") return TOOL_SECURITY_SCHEMES;
  if (mcpAuthMode === "off") return NOAUTH_TOOL_SECURITY_SCHEMES;
  return null;
}

const mitSecuritySchemes = (tool, schemes) => (schemes ? { ...tool, securitySchemes: schemes } : tool);

export function applyToolSecuritySchemes(server, mcpAuthMode = config.auth.mcpAuth) {
  const schemes = activeSecuritySchemes(mcpAuthMode);
  umhuelleSdkHandler(server, {
    methode: "tools/list",
    schema: ListToolsRequestSchema,
    umhuelle: (original) => async (request, extra) => {
      const ergebnis = await original(request, extra);
      return { ...ergebnis, tools: ergebnis.tools.map((tool) => mitSecuritySchemes(tool, schemes)) };
    },
  });
}
