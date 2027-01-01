import type { WerkzeugServer, Werkzeugoptionen } from "./kontext.ts";
import { registerTools } from "./mcp-tools.ts";
import { oauthBearerChallenge, TENANT_REJECT } from "../kundenkonto/eingang.ts";
import { MCP_ERROR_CODE, MCP_TEXTS } from "../i18n/eingang.ts";

const NO_TENANT_ERROR = "insufficient_scope";
const NO_TENANT_DESCRIPTION = "No Hermes account is linked to this login";

const MCP_WWW_AUTHENTICATE_META = "mcp/www_authenticate";

function buildNoTenantResult() {
  const text = MCP_TEXTS.en.errors[MCP_ERROR_CODE.NO_TENANT_LINKED];
  return Object.freeze({
    content: Object.freeze([Object.freeze({ type: "text", text })]),
    isError: true,
    _meta: Object.freeze({
      [MCP_WWW_AUTHENTICATE_META]: Object.freeze([oauthBearerChallenge(NO_TENANT_ERROR, NO_TENANT_DESCRIPTION)]),
    }),
  });
}

function noTenantFacade(server: WerkzeugServer, stubHandler: () => Promise<unknown>): WerkzeugServer {
  return {
    registerTool: (name, config) => server.registerTool(name, config, stubHandler),
    registerResource: (...args) => server.registerResource(...args),
  };
}

export function registerNoTenantStubs(server: WerkzeugServer, toolContext: Werkzeugoptionen): void {
  const result = buildNoTenantResult();
  const stubHandler = () => Promise.resolve(result);
  registerTools(noTenantFacade(server, stubHandler), { ...toolContext, scopedTenant: TENANT_REJECT });
}
