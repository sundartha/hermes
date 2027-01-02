import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { feld } from "../fehler.ts";
import { alsWerkzeugServer, type Werkzeugoptionen } from "../kontext.ts";
import { registerTools } from "../mcp-tools.ts";
import type { McpDrosseln } from "../mcp-rate-limit.ts";
import { registerNoTenantStubs } from "../mcp-no-tenant.ts";
import { HERMES_SERVER_INFO, mcpServerOptions } from "../mcp-server-info.ts";
import { applyToolSecuritySchemes } from "../mcp-security-schemes.ts";
import { zaehleWerkzeugaufrufe } from "../werkzeug-zaehlung.ts";
import { beantworteZustandslos } from "../zustandslos.ts";
import { consultAllowedFor, consultToreFor } from "../../consult/eingang.ts";
import { ANON_IDENTITY, makeMcpAuth, TENANT_REJECT } from "../../kundenkonto/eingang.ts";
import {
  audit,
  fehlerText,
  hashEmail,
  createMcpOriginGuard,
  createMcpCors,
  mcpErlaubteOrigins,
  RATE_LIMIT_BODY,
  respondTooManyRequests,
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
  HTTP_METHOD_NOT_ALLOWED,
  HTTP_SERVER_ERROR,
} from "../../utils/eingang.ts";
import { isChatGptEgressIp } from "../../ui/chatgpt-egress.ts";

const WERKZEUGNAME = z.string().min(1);

interface Anmeldung {
  auth?: { sub?: string | undefined; email?: string | null | undefined } | undefined;
}

type Anfrage = Pick<Request, "ip" | "body"> & Anmeldung;

interface Mandantlocals extends Record<string, unknown> {
  scopedTenant: string;
}

interface Abhaengigkeiten {
  config: {
    server: { publicUrl: string };
    safety: { mcpAllowedOrigins: string[]; mcpOriginEnforce: boolean };
    tenancy: { mcpUiEnabled: boolean };
  };
  store: { resolveProfile: (tenantId: string) => Promise<unknown> };
  requestTenant: (req: Request) => string;
  mandantAufloesen: RequestHandler;
  mcpDrosseln: McpDrosseln;
  bodyParsers: RequestHandler[];
  texte: NonNullable<Werkzeugoptionen["texte"]>;
}

export function mcpRequestLabel(body: unknown): unknown {
  const method = feld(body, "method");
  const werkzeug = WERKZEUGNAME.safeParse(method === "tools/call" ? feld(feld(body, "params"), "name") : null);
  return werkzeug.success ? `tools/call ${werkzeug.data}` : method ?? "";
}

function auditNoTenant(scopedTenant: string, req: Anfrage): void {
  if (scopedTenant !== TENANT_REJECT) return;
  audit("auth_failed", req, "path=/mcp grund=kein_tenant");
}

function rejectIfNoTenant(scopedTenant: string, req: Anfrage, res: Response): boolean {
  if (scopedTenant !== TENANT_REJECT || req.auth) return false;
  res.status(HTTP_FORBIDDEN).json({ error: "no_tenant_linked" });
  return true;
}

function rejectIfBatch(req: Anfrage, res: Response): boolean {
  if (!Array.isArray(req.body)) return false;
  res.status(HTTP_BAD_REQUEST).json({
    jsonrpc: "2.0",
    error: {
      code: -32600,
      message: "Invalid Request: send exactly one JSON-RPC message per request, batches are not supported",
    },
    id: null,
  });
  return true;
}

function logAndResolveIdentity({ req, scopedTenant }: { req: Anfrage; scopedTenant: string }): string | null {
  if (req.auth)
    console.log(
      "[mcp]",
      req.auth.email ? hashEmail(req.auth.email) : "anonym",
      `tenant=${scopedTenant}`,
      mcpRequestLabel(req.body),
    );
  return req.auth ? [req.auth.email, req.auth.sub].find(Boolean) ?? ANON_IDENTITY : null;
}

export function makeMcpRoutes({ config, store, requestTenant, mandantAufloesen, mcpDrosseln, bodyParsers, texte }: Abhaengigkeiten): Router {
  const router = Router();
  const anmeldungPruefen = makeMcpAuth({ ablehnungsDrossel: mcpDrosseln.ablehnung, ipSperre: mcpDrosseln.ipSperre });

  function mcpAuth(req: Request, res: Response, next: NextFunction): void {
    anmeldungPruefen(req, res, next).catch(next);
  }

  function mandantDrossel(req: Request, res: Response, next: NextFunction): void {
    const scopedTenant = requestTenant(req);
    Object.assign(res.locals, { scopedTenant });
    const { allowed, retryAfterS } = mcpDrosseln.mandant(req, { scopedTenant });
    if (allowed) next();
    else respondTooManyRequests(res, { retryAfterS, body: RATE_LIMIT_BODY });
  }

  async function bediene(req: Request, res: Response<unknown, Mandantlocals>): Promise<void> {
    const scopedTenant = res.locals.scopedTenant;
    auditNoTenant(scopedTenant, req);
    if (rejectIfNoTenant(scopedTenant, req, res)) return;
    const identity = logAndResolveIdentity({ req, scopedTenant });
    if (rejectIfBatch(req, res)) return;
    const profile = await store.resolveProfile(scopedTenant);
    try {
      const consultLoop = consultAllowedFor(profile);
      const serverOptions = mcpServerOptions({
        uiEnabled: config.tenancy.mcpUiEnabled,
        consultLoop,
      });
      const server = new McpServer(HERMES_SERVER_INFO, serverOptions);
      const uiEnabled = config.tenancy.mcpUiEnabled;
      const chatgpt = isChatGptEgressIp(req.ip);
      if (uiEnabled) console.log("[mcp] client-class", chatgpt ? "chatgpt" : "andere");
      const uiHost = { enabled: uiEnabled, chatgptEgress: uiEnabled && chatgpt };
      const register = scopedTenant === TENANT_REJECT ? registerNoTenantStubs : registerTools;
      register(alsWerkzeugServer(server), {
        texte,
        identity,
        scopedTenant,
        consultAllowed: consultLoop,
        consultTore: { ...consultToreFor(profile) },
        uiHost,
      });
      applyToolSecuritySchemes(server);
      zaehleWerkzeugaufrufe(server, { chatgpt });
      await beantworteZustandslos(server, req, res);
    } catch (err) {
      console.error("[mcp]", fehlerText(err));
      if (!res.headersSent)
        res
          .status(HTTP_SERVER_ERROR)
          .json({ jsonrpc: "2.0", error: { code: -32603, message: "internal error" }, id: null });
    }
  }

  router.use(
    "/mcp",
    createMcpOriginGuard({
      erlaubteOrigins: mcpErlaubteOrigins({
        publicUrl: config.server.publicUrl,
        zusaetzlicheOrigins: config.safety.mcpAllowedOrigins,
      }),
      enforce: config.safety.mcpOriginEnforce,
      ablehnungsDrossel: mcpDrosseln.ablehnung,
    }),
  );

  router.use(
    "/mcp",
    createMcpCors({
      corsOrigins: mcpErlaubteOrigins({ publicUrl: undefined, zusaetzlicheOrigins: config.safety.mcpAllowedOrigins }),
    }),
  );

  router.post("/mcp", mcpAuth, mandantAufloesen, mandantDrossel, ...bodyParsers, (req: Request, res: Response<unknown, Mandantlocals>, next: NextFunction) => {
    bediene(req, res).catch(next);
  });
  router.get("/mcp", (_req, res) =>
    res.status(HTTP_METHOD_NOT_ALLOWED).json({ error: "POST only (stateless transport)" }),
  );
  router.delete("/mcp", (_req, res) =>
    res.status(HTTP_METHOD_NOT_ALLOWED).json({ error: "POST only (stateless transport)" }),
  );

  return router;
}
