import { Router } from "express";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { registerTools } from "../mcp-tools.js";
import { HERMES_SERVER_INFO, MCP_BASE_INSTRUCTIONS } from "../mcp-server-info.js";
import { applyToolSecuritySchemes } from "../mcp-security-schemes.js";
import { AUTH_FAILED_GRUND } from "../util.ts";
import { createRateLimiter } from "../middleware.ts";
import { BOOTSTRAP_TENANT_ID } from "../begriffe/mandant.ts";
import { PROBE_MANGEL, PROBE_VORAB_METHODE } from "../begriffe/anrufe.ts";
import { elevenlabsConvai } from "../elevenlabs/registry.ts";
import { pruefeKoerper } from "../utils/eingabe-pruefen.ts";
import { STARTSPRACHE } from "../konfiguration/standardsprache.ts";

export const PROBE_MCP_PATH = "/intern/probe/mcp";
export const PROBE_WERKZEUGE = Object.freeze([
  "get_agent_number",
  "place_call",
  "get_call_status",
  "get_call_result",
  "list_calls",
  "cancel_call",
]);
const PROBE_TOKEN_MIN_LENGTH = 32;
const ABRUFE_PRO_MINUTE = 30;
const PROBE_IDENTITAET = "probe";
const SOLLWERT = z.string().min(1);
const VORAB_ANFRAGE = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: z.number(),
    method: z.literal(PROBE_VORAB_METHODE),
    params: z.object({ auftraggeber: SOLLWERT, vorname: SOLLWERT }).strict(),
  })
  .strict();

function nurProbeWerkzeuge(server) {
  return {
    registerTool: (name, ...rest) => {
      if (PROBE_WERKZEUGE.includes(name)) server.registerTool(name, ...rest);
    },
  };
}

const weichtAb = (ist, soll) => ist.trim() !== soll.trim();

function mandantMaengel(store, soll) {
  const { ownerName, firstName } = store.tenantContext(BOOTSTRAP_TENANT_ID);
  const befunde = {
    [PROBE_MANGEL.MANDANT_NICHT_AKTIV]: store.tenantInactive(BOOTSTRAP_TENANT_ID),
    [PROBE_MANGEL.AUFTRAGGEBER_FEHLT]: !ownerName,
    [PROBE_MANGEL.AUFTRAGGEBER_WEICHT_AB]: Boolean(ownerName) && weichtAb(ownerName, soll.auftraggeber),
    [PROBE_MANGEL.VORNAME_WEICHT_AB]: weichtAb(firstName, soll.vorname),
  };
  return Object.values(PROBE_MANGEL).filter((mangel) => befunde[mangel]);
}

async function vorabBeantworten({ store, config }, req, res) {
  const anfrage = pruefeKoerper(res, { schema: VORAB_ANFRAGE }, req.body);
  if (anfrage === undefined) return undefined;
  const agent = await elevenlabsConvai().probeAgentMaengel(config.voice.elevenLabsOutbound);
  const maengel = [...mandantMaengel(store, anfrage.params), ...agent];
  return res.json({ jsonrpc: "2.0", id: anfrage.id, result: { maengel } });
}

export function makeInternProbeMcpRoutes({ config, store, bearerAbgewiesen }) {
  const router = Router();
  const begrenzer = createRateLimiter(ABRUFE_PRO_MINUTE);
  const schluessel = () => ({
    erwartet: config.auth.probeToken,
    mindestLaenge: PROBE_TOKEN_MIN_LENGTH,
    grund: AUTH_FAILED_GRUND.PROBE_TOKEN,
  });

  async function bediene(req, res) {
    const server = new McpServer(HERMES_SERVER_INFO, { instructions: MCP_BASE_INSTRUCTIONS });
    registerTools(nurProbeWerkzeuge(server), {
      identity: PROBE_IDENTITAET,
      scopedTenant: BOOTSTRAP_TENANT_ID,
      consultAllowed: false,
      language: STARTSPRACHE,
    });
    applyToolSecuritySchemes(server);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }

  router.post(PROBE_MCP_PATH, begrenzer, (req, res, next) => {
    if (bearerAbgewiesen(schluessel(), req, res)) return undefined;
    if (req.body.method === PROBE_VORAB_METHODE) return vorabBeantworten({ store, config }, req, res).catch(next);
    return bediene(req, res).catch(next);
  });

  return router;
}
