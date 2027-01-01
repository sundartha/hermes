import type { Express, NextFunction, Request, Response } from "express";

import {
  HTTP_FORBIDDEN,
  HTTP_UNAUTHORIZED,
  audit,
  safeEqual,
  pruefeAblehnungsDrossel,
  sende429WennGesperrt,
  anfrage,
  antworteFehler,
  imHintergrund,
  isLocalSocket,
  MS_PER_MINUTE,
  stelleTakt,
} from "../utils/eingang.ts";
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from "jose";
import { z } from "zod";
import { config } from "../config.ts";

interface Treffer {
  allowed: boolean;
  retryAfterS: number;
}

type AblehnungsDrossel = (req: Request, angaben: { verifizierteSub: string | null }) => Treffer;
type IpSperre = (req: Request) => Treffer;

interface Drosseln {
  ablehnungsDrossel: AblehnungsDrossel;
  ipSperre: IpSperre;
}

interface Ablehnung {
  req: Request;
  res: Response;
  ablehnungsDrossel: AblehnungsDrossel;
  verifizierteSub?: string | null;
  grund: string;
}

type Schluesselsatz = ReturnType<typeof createRemoteJWKSet>;

export function legacyLocalBypassAllowed(req: Pick<Request, "socket">, isProduction = config.server.isProduction): boolean {
  return !isProduction && isLocalSocket(req);
}

const audience = (): string => config.auth.oauthAudience || `${config.server.publicUrl}/mcp`;
const metadataUrl = (): string => `${config.server.publicUrl}/.well-known/oauth-protected-resource`;

export const OAUTH_SCOPES = Object.freeze(["openid", "email", "offline_access"]);
const OAUTH_SCOPE_PARAM = OAUTH_SCOPES.join(" ");

const GRANT_ONLY_SCOPES = Object.freeze(["offline_access"]);

export const ENFORCED_OAUTH_SCOPES = Object.freeze(
  OAUTH_SCOPES.filter((scope) => !GRANT_ONLY_SCOPES.includes(scope)),
);

const OAUTH_METADATEN_FRIST_MS = 5_000;

const OAUTH_METADATEN = z.object({ jwks_uri: z.string().min(1) });

async function leseJwksUri(pfad: string): Promise<string> {
  const response = await anfrage(`${config.auth.oauthIssuerUrl}${pfad}`, { fristMs: OAUTH_METADATEN_FRIST_MS });
  if (!response.ok) throw new Error(`${pfad} HTTP ${String(response.status)}`);
  return OAUTH_METADATEN.parse(await response.json()).jwks_uri;
}

function discoverJwksUri(): Promise<string> {
  return leseJwksUri("/.well-known/openid-configuration").catch(() => leseJwksUri("/.well-known/oauth-authorization-server"));
}

const JWKS_ERNEUERUNG_MINUTEN = 5;
const JWKS_ERNEUERUNG_TAKT_MS = JWKS_ERNEUERUNG_MINUTEN * MS_PER_MINUTE;

let jwks: Schluesselsatz | null = null;
let jwksFehlerGemeldet = false;

async function erneuereJwks(satz: Schluesselsatz): Promise<void> {
  await satz.reload();
  jwksFehlerGemeldet = false;
}

function meldeJwksFehler(err: unknown): void {
  if (jwksFehlerGemeldet) return;
  jwksFehlerGemeldet = true;
  audit("jwks_erneuerung_fehlgeschlagen", null, `grund=${auditGrund(err)}`);
}

async function getJwks(): Promise<Schluesselsatz> {
  if (jwks) return jwks;
  const satz = createRemoteJWKSet(new URL(await discoverJwksUri()), { cacheMaxAge: Infinity });
  jwks = satz;
  stelleTakt(() => {
    imHintergrund(() => erneuereJwks(satz), meldeJwksFehler);
  }, JWKS_ERNEUERUNG_TAKT_MS).unref();
  return satz;
}

function sendBearerChallenge(res: Response, challenge: string, { error, status = HTTP_UNAUTHORIZED }: { error: string; status?: number }): void {
  res.set("WWW-Authenticate", challenge);
  antworteFehler(res, status, error);
}

function bearerChallenge(paare: [string, string][]): string {
  return `Bearer ${paare.map(([schluessel, wert]) => `${schluessel}="${wert}"`).join(", ")}`;
}

export function oauthBearerChallenge(error: string, description: string): string {
  return bearerChallenge([
    ["resource_metadata", metadataUrl()],
    ["scope", OAUTH_SCOPE_PARAM],
    ["error", error],
    ["error_description", description],
  ]);
}

function deny401(res: Response, description: string): void {
  sendBearerChallenge(res, oauthBearerChallenge("invalid_token", description), { error: description });
}

const worte = (text: string): string[] => text.trim().split(/\s+/);

function grantedScopes({ scope, scp }: JWTPayload): unknown[] {
  if (typeof scope === "string" && scope.trim() !== "") return worte(scope);
  if (Array.isArray(scp)) return scp;
  return typeof scp === "string" ? worte(scp) : [];
}

function hasRequiredScopes(payload: JWTPayload): boolean {
  const granted = new Set(grantedScopes(payload));
  return ENFORCED_OAUTH_SCOPES.every((scope) => granted.has(scope));
}

function deny403InsufficientScope(res: Response): void {
  const challenge = bearerChallenge([
    ["error", "insufficient_scope"],
    ["scope", OAUTH_SCOPE_PARAM],
    ["resource_metadata", metadataUrl()],
    ["error_description", "Token traegt nicht alle geforderten Scopes"],
  ]);
  sendBearerChallenge(res, challenge, { error: "insufficient_scope", status: HTTP_FORBIDDEN });
}

const STATIC_BEARER_CHALLENGE = 'Bearer error="invalid_token"';

function nichtLeererString(wert: unknown): string | null {
  return typeof wert === "string" && wert ? wert : null;
}

function auditGrund(err: unknown): string {
  return nichtLeererString(Reflect.get(Object(err), "code")) ?? nichtLeererString(Reflect.get(Object(err), "name")) ?? "invalid_token";
}

function mitAblehnungsDrossel({ req, res, ablehnungsDrossel, verifizierteSub = null, grund }: Ablehnung, sende: () => void): void {
  if (!pruefeAblehnungsDrossel(req, res, { ablehnungsDrossel, verifizierteSub })) return;
  audit("auth_failed", req, grund);
  sende();
}

function makeVerifyOauth(ablehnungsDrossel: AblehnungsDrossel): (req: Request, res: Response, next: NextFunction) => Promise<void> {
  return async function verifyOauth(req: Request, res: Response, next: NextFunction): Promise<void> {
    const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    if (!token) {
      mitAblehnungsDrossel({ req, res, ablehnungsDrossel, grund: "path=/mcp grund=kein_token" }, () => {
        deny401(res, "Kein Token");
      });
      return;
    }
    try {
      const { payload } = await jwtVerify(token, await getJwks(), {
        issuer: config.auth.oauthIssuerUrl,
        audience: audience(),
        clockTolerance: 30,
        requiredClaims: ["exp"],
      });
      const { sub, email } = payload;
      if (!hasRequiredScopes(payload)) {
        mitAblehnungsDrossel(
          { req, res, ablehnungsDrossel, verifizierteSub: nichtLeererString(sub), grund: "path=/mcp grund=insufficient_scope" },
          () => {
            deny403InsufficientScope(res);
          },
        );
        return;
      }
      Object.assign(req, { auth: { sub, email: nichtLeererString(email), claims: payload } });
      next();
    } catch (err) {
      const verifizierteSub = err instanceof errors.JWTExpired ? nichtLeererString(err.payload.sub) : null;
      mitAblehnungsDrossel({ req, res, ablehnungsDrossel, verifizierteSub, grund: `path=/mcp grund=${auditGrund(err)}` }, () => {
        deny401(res, "Token-Pruefung fehlgeschlagen");
      });
    }
  };
}

function makeVerifyStatic({ ablehnungsDrossel, ipSperre }: Drosseln): (req: Request, res: Response, next: NextFunction) => void {
  const lehneAb = (req: Request, res: Response, { grund, error }: { grund: string; error: string }): void => {
    mitAblehnungsDrossel({ req, res, ablehnungsDrossel, grund }, () => {
      sendBearerChallenge(res, STATIC_BEARER_CHALLENGE, { error });
    });
  };

  return function verifyStatic(req: Request, res: Response, next: NextFunction): void {
    if (!sende429WennGesperrt(res, ipSperre(req))) return;
    if (config.auth.mcpAuthToken) {
      if (safeEqual(req.headers.authorization ?? "", `Bearer ${config.auth.mcpAuthToken}`)) next();
      else lehneAb(req, res, { grund: "path=/mcp", error: "unauthorized" });
      return;
    }
    if (config.auth.mcpAuth === "token") {
      lehneAb(req, res, { grund: "path=/mcp grund=kein_token", error: "unauthorized" });
      return;
    }
    if (legacyLocalBypassAllowed(req)) {
      next();
      return;
    }
    lehneAb(req, res, {
      grund: "path=/mcp",
      error: "MCP_AUTH_TOKEN nicht gesetzt - /mcp ist nur von localhost (ausserhalb Produktion) erreichbar",
    });
  };
}

export function makeMcpAuth({ ablehnungsDrossel, ipSperre }: Partial<Drosseln>): (req: Request, res: Response, next: NextFunction) => Promise<void> {
  if (!ablehnungsDrossel) throw new Error("makeMcpAuth: ablehnungsDrossel fehlt (fail-closed)");
  if (!ipSperre) throw new Error("makeMcpAuth: ipSperre fehlt (fail-closed)");
  const verifyOauth = makeVerifyOauth(ablehnungsDrossel);
  const verifyStatic = makeVerifyStatic({ ablehnungsDrossel, ipSperre });

  return async function mcpAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
    if (config.auth.mcpAuth === "oauth") await verifyOauth(req, res, next);
    else if (config.auth.mcpAuth === "off") next();
    else verifyStatic(req, res, next);
  };
}

export function registerWellKnown(app: Express): void {
  const doc = (): Record<string, unknown> => {
    const authorizationServers = config.auth.oauthIssuerUrl ? [config.auth.oauthIssuerUrl] : [];
    return {
      resource: audience(),
      authorization_servers: authorizationServers,
      bearer_methods_supported: ["header"],
      ...(authorizationServers.length > 0 ? { scopes_supported: [...OAUTH_SCOPES] } : {}),
    };
  };
  app.get("/.well-known/oauth-protected-resource", (_q, res) => res.json(doc()));
  app.get("/.well-known/oauth-protected-resource/mcp", (_q, res) => res.json(doc()));
}
