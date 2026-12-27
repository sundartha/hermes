import { registerTools } from "./mcp-tools.js";
import { oauthBearerChallenge, TENANT_REJECT } from "../kundenkonto/eingang.ts";
import { MCP_TEXTS } from "../i18n/eingang.ts";
import { BEZAHL_PFAD, oeffentlicheAdresse } from "../begriffe/eingang.ts";

const NO_TENANT_ERROR = "insufficient_scope";
const NO_TENANT_DESCRIPTION = "No Hermes account is linked to this login";

const MCP_WWW_AUTHENTICATE_META = "mcp/www_authenticate";

function buildNoTenantResult(publicUrl) {
  const text = MCP_TEXTS.en.noTenantLinked(oeffentlicheAdresse(publicUrl, BEZAHL_PFAD));
  return Object.freeze({
    content: Object.freeze([Object.freeze({ type: "text", text })]),
    isError: true,
    _meta: Object.freeze({
      [MCP_WWW_AUTHENTICATE_META]: Object.freeze([oauthBearerChallenge(NO_TENANT_ERROR, NO_TENANT_DESCRIPTION)]),
    }),
  });
}

function noTenantFacade(server, stubHandler) {
  return {
    registerTool: (name, config) => server.registerTool(name, config, stubHandler),
    registerResource: (...args) => server.registerResource(...args),
  };
}

export function registerNoTenantStubs(server, { publicUrl, ...toolContext }) {
  const result = buildNoTenantResult(publicUrl);
  const stubHandler = async () => result;
  registerTools(noTenantFacade(server, stubHandler), { ...toolContext, scopedTenant: TENANT_REJECT });
}
