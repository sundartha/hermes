import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { feld } from "../fehler.ts";
import { alsWerkzeugServer, type WerkzeugServer, type Werkzeugoptionen } from "../kontext.ts";
import { registerTools } from "../mcp-tools.ts";
import { HERMES_SERVER_INFO, MCP_BASE_INSTRUCTIONS } from "../mcp-server-info.ts";
import { applyToolSecuritySchemes } from "../mcp-security-schemes.ts";
import { beantworteZustandslos } from "../zustandslos.ts";
import { AUTH_FAILED_GRUND, createRateLimiter, pruefeKoerper } from "../../utils/eingang.ts";
import { BOOTSTRAP_TENANT_ID, PROBE_MANGEL, PROBE_VORAB_METHODE, type Kundenkontext } from "../../begriffe/eingang.ts";
import { elevenlabsConvai } from "../../elevenlabs/registry.ts";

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

type Soll = z.infer<typeof VORAB_ANFRAGE>["params"];

interface Probespeicher {
  tenantContext: (tenantId: string) => Promise<Pick<Kundenkontext, "ownerName" | "firstName">>;
  tenantInactive: (tenantId: string) => boolean | Promise<boolean>;
}

interface Probekonfiguration {
  auth: { probeToken: string };
  voice: { elevenLabsOutbound: Parameters<ReturnType<typeof elevenlabsConvai>["probeAgentMaengel"]>[0] };
}

interface Vorabdienste {
  config: Probekonfiguration;
  store: Probespeicher;
}

interface Abhaengigkeiten extends Vorabdienste {
  bearerAbgewiesen: (
    schluessel: { erwartet: string; mindestLaenge: number; grund: string },
    req: Request,
    res: Response,
  ) => boolean;
  texte: NonNullable<Werkzeugoptionen["texte"]>;
}

function nurProbeWerkzeuge(server: WerkzeugServer): WerkzeugServer {
  return {
    registerTool: (name, ...rest) => {
      if (PROBE_WERKZEUGE.includes(name)) server.registerTool(name, ...rest);
    },
    registerResource: (...args) => server.registerResource(...args),
  };
}

const weichtAb = (ist: string, soll: string): boolean => ist.trim() !== soll.trim();

async function mandantMaengel(store: Probespeicher, soll: Soll): Promise<string[]> {
  const { ownerName, firstName } = await store.tenantContext(BOOTSTRAP_TENANT_ID);
  const befunde = {
    [PROBE_MANGEL.MANDANT_NICHT_AKTIV]: await store.tenantInactive(BOOTSTRAP_TENANT_ID),
    [PROBE_MANGEL.AUFTRAGGEBER_FEHLT]: !ownerName,
    [PROBE_MANGEL.AUFTRAGGEBER_WEICHT_AB]: Boolean(ownerName) && weichtAb(ownerName, soll.auftraggeber),
    [PROBE_MANGEL.VORNAME_WEICHT_AB]: weichtAb(firstName, soll.vorname),
  };
  return Object.values(PROBE_MANGEL).filter((mangel) => befunde[mangel]);
}

async function vorabBeantworten({ store, config }: Vorabdienste, req: Request, res: Response): Promise<Response | undefined> {
  const anfrage = pruefeKoerper(res, { schema: VORAB_ANFRAGE }, req.body);
  if (anfrage === undefined) return undefined;
  const agent = await elevenlabsConvai().probeAgentMaengel(config.voice.elevenLabsOutbound);
  const maengel = [...(await mandantMaengel(store, anfrage.params)), ...agent];
  return res.json({ jsonrpc: "2.0", id: anfrage.id, result: { maengel } });
}

export function makeInternProbeMcpRoutes({ config, store, bearerAbgewiesen, texte }: Abhaengigkeiten): Router {
  const router = Router();
  const begrenzer = createRateLimiter(ABRUFE_PRO_MINUTE);
  const schluessel = () => ({
    erwartet: config.auth.probeToken,
    mindestLaenge: PROBE_TOKEN_MIN_LENGTH,
    grund: AUTH_FAILED_GRUND.PROBE_TOKEN,
  });

  async function bediene(req: Request, res: Response): Promise<void> {
    const server = new McpServer(HERMES_SERVER_INFO, { instructions: MCP_BASE_INSTRUCTIONS });
    registerTools(nurProbeWerkzeuge(alsWerkzeugServer(server)), {
      texte,
      identity: PROBE_IDENTITAET,
      scopedTenant: BOOTSTRAP_TENANT_ID,
      consultAllowed: false,
    });
    applyToolSecuritySchemes(server);
    await beantworteZustandslos(server, req, res);
  }

  router.post(PROBE_MCP_PATH, begrenzer, (req, res, next) => {
    if (bearerAbgewiesen(schluessel(), req, res)) return;
    const beantworte = feld(req.body, "method") === PROBE_VORAB_METHODE ? vorabBeantworten({ store, config }, req, res) : bediene(req, res);
    beantworte.catch(next);
  });

  return router;
}
