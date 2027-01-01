import crypto from "crypto";
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";
import { TENANT_STATUS, isKnownPlanSlug } from "../begriffe/eingang.ts";
import {
  auditAuthFailed,
  AUTH_FAILED_GRUND,
  antworteFehler,
  fehlerText,
  jetztMs,
  createRateLimiter,
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
  HTTP_FOUND,
  HTTP_NOT_FOUND,
  HTTP_NO_CONTENT,
  HTTP_OK,
  HTTP_SERVER_ERROR,
  HTTP_UNAUTHORIZED,
} from "../utils/eingang.ts";
import { config } from "../config.ts";
import { istBetreiber, istEingetragen } from "./betreiber.ts";
import {
  clearCookies,
  KAUF_COOKIE,
  readCookie,
  readSignedCookie,
  SESSION_COOKIE_NAME,
  setCookies,
  setzeSitzungsCookie,
  signValue,
  verifyValue,
} from "./sitzungs-cookie.ts";
import { makePkce, type makeOidc } from "./workos-anmeldung.ts";
import type { makeAuditStore } from "./audit-store.ts";
import type { Kontenablage } from "./konten-ablage.ts";
import type { makeSessions } from "./sitzungen-ablage.ts";

type Oidc = ReturnType<typeof makeOidc>;
type Anmeldeergebnis = Awaited<ReturnType<Oidc["exchange"]>>;
type Sitzungen = ReturnType<typeof makeSessions>;
type Pruefprotokoll = ReturnType<typeof makeAuditStore>;
type Konto = NonNullable<Awaited<ReturnType<Kontenablage["resolve"]>>>;
type Angemeldeter = Anmeldeergebnis["claims"] & Partial<Pick<Anmeldeergebnis, "workosSessionId">>;
type KundenAnfrage = Request<{ id: string }>;

interface Auswahl {
  tarif?: string;
  gutschein?: string;
}

interface Anmeldedienste {
  secret: string;
  redirectUri: string;
  ttlSeconds: number;
  oidc: Oidc;
  accounts: Pick<Kontenablage, "upsertOnFirstLogin">;
  sessions: Pick<Sitzungen, "create" | "get" | "invalidateById">;
  audit: Pruefprotokoll;
  bezahlPfad?: ((auswahl: Auswahl) => string) | undefined;
  postLoginPath?: string | undefined;
  postLogoutUrl?: string | undefined;
  applyTenantIdentity?: (
    tenantId: string,
    name: { firstName: string | undefined; lastName: string | undefined },
  ) => Promise<void>;
  loginCookieTtlSeconds?: number | undefined;
  devLoginEnabled?: boolean;
}

type Abmeldedienste = Pick<Anmeldedienste, "secret" | "sessions" | "oidc" | "postLogoutUrl"> & {
  loginCookieTtlSeconds: number;
};

interface Sitzungspruefung {
  secret: string;
  sessions: Pick<Sitzungen, "get">;
  accounts: Pick<Kontenablage, "resolve">;
}

interface Websitzung {
  acct: Konto;
  sub: string;
}

interface Freigabedienste {
  accounts: Pick<Kontenablage, "listTenants" | "setStatus">;
  sessions: Pick<Sitzungen, "invalidateByTenant">;
  audit: Pruefprotokoll;
  webAuthMw: RequestHandler;
  adminMw: RequestHandler;
  store: { clearSuspendedAt: (tenantId: string) => Promise<void> };
}

const RANDOM_BYTES = 16;
const DEFAULT_LOGIN_COOKIE_TTL_SECONDS = 1800;
export const LOGIN_ROUTE = "/auth/login";
const RETRY_PARAM = "retry";
const STATE_RETRY_MARKER = "~retry";
const markRetryState = (token: string) => token + STATE_RETRY_MARKER;
const STATE_TRENNER = "~";
const GUTSCHEIN_VORSILBE = "g.";
const GUTSCHEIN = z.string().regex(/^[A-Za-z0-9_-]{1,500}$/);
const AUSWAHL = z.object({
  tarif: z.string().refine(isKnownPlanSlug),
  gutschein: GUTSCHEIN.optional().catch(undefined),
});
function gepruefteAuswahl(eingabe: unknown): Auswahl {
  const gewaehlt = AUSWAHL.safeParse(eingabe);
  if (!gewaehlt.success) return {};
  const { tarif, gutschein } = gewaehlt.data;
  return { tarif, ...(gutschein && { gutschein }) };
}
const stateMitAuswahl = (token: string, { tarif, gutschein }: Auswahl) =>
  [token, tarif, gutschein && `${GUTSCHEIN_VORSILBE}${gutschein}`].join(STATE_TRENNER);
const STATE = z.string().catch("");
const AUSWAHL_IM_STATE = STATE.transform((state) => {
  const teile = state.split(STATE_TRENNER);
  const gutschein = teile.find((teil) => teil.startsWith(GUTSCHEIN_VORSILBE))?.slice(GUTSCHEIN_VORSILBE.length);
  return gepruefteAuswahl({ tarif: teile.find(isKnownPlanSlug), gutschein });
});
function anmeldePfad(auswahl: Auswahl, { neustart = false } = {}): string {
  const abfrage = new URLSearchParams({ ...auswahl, ...(neustart && { [RETRY_PARAM]: "1" }) }).toString();
  return abfrage ? `${LOGIN_ROUTE}?${abfrage}` : LOGIN_ROUTE;
}
const sessionExpiredPage = (anmeldeLink: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Session expired</title></head><body>
<h1>Session expired</h1>
<p>Your sign-in session has expired, or your browser is blocking cookies. Please allow cookies for this site and sign in again.</p>
<p><a href="${anmeldeLink.replaceAll("&", "&amp;")}">Sign in again</a></p>
</body></html>`;

const ERROR_CSRF_STATE_INVALID = "csrf_state_invalid";
const DEV_LOGIN_DEFAULTS = { sub: "dev-user", email: "dev@local.test" };
const NICHTLEERER_TEXT = z.string().min(1);
const DEV_LOGIN_FELDER = {
  sub: NICHTLEERER_TEXT.catch(DEV_LOGIN_DEFAULTS.sub),
  email: NICHTLEERER_TEXT.catch(DEV_LOGIN_DEFAULTS.email),
};
const DEV_LOGIN_SCHEMA = z.object(DEV_LOGIN_FELDER).catch(DEV_LOGIN_DEFAULTS);
const ERROR_LOGIN_FAILED = "login_failed";

const AUSWAHL_COOKIE = "__Host-auswahl";

const LOGIN_FLOW_COOKIE_NAMES = ["pkce_verifier", "oauth_state", "oidc_nonce"];

function auswahlFuerAnmeldung(req: Request, secret: string): Auswahl {
  const ausDemLink = gepruefteAuswahl(req.query);
  return ausDemLink.tarif ? ausDemLink : AUSWAHL_IM_STATE.parse(readSignedCookie(req, AUSWAHL_COOKIE, secret));
}

function merkeAuswahl(
  res: Response,
  auswahl: Auswahl,
  { secret, ttlSeconds }: { secret: string; ttlSeconds: number },
): void {
  const wert = auswahl.tarif ? signValue(stateMitAuswahl("", auswahl), secret) : null;
  setCookies(res, [[AUSWAHL_COOKIE, wert, ttlSeconds]]);
}

function rejectCsrf(res: Response): void {
  res.status(HTTP_BAD_REQUEST).send(ERROR_CSRF_STATE_INVALID);
}

function recoverLogin(req: Request, res: Response): void {
  const auswahl = AUSWAHL_IM_STATE.parse(req.query["state"]);
  if (STATE.parse(req.query["state"]).endsWith(STATE_RETRY_MARKER)) {
    res.status(HTTP_OK).send(sessionExpiredPage(anmeldePfad(auswahl)));
    return;
  }
  res.redirect(HTTP_FOUND, anmeldePfad(auswahl, { neustart: true }));
}

async function meldeAb(
  { secret, sessions, oidc, postLogoutUrl, loginCookieTtlSeconds }: Abmeldedienste,
  req: Request,
  res: Response,
): Promise<void> {
  const sessionId = readSignedCookie(req, SESSION_COOKIE_NAME, secret);
  const sitzung = sessionId ? await sessions.get(sessionId) : null;
  if (sessionId) await sessions.invalidateById(sessionId);
  clearCookies(res, [SESSION_COOKIE_NAME, KAUF_COOKIE]);
  merkeAuswahl(res, gepruefteAuswahl(req.body), { secret, ttlSeconds: loginCookieTtlSeconds });
  if (!sitzung?.workosSessionId) {
    res.status(HTTP_NO_CONTENT).end();
    return;
  }
  res
    .status(HTTP_OK)
    .json({ logoutUrl: oidc.sessionLogoutUrl({ workosSessionId: sitzung.workosSessionId, returnTo: postLogoutUrl }) });
}

export function makeWebAuthRoutes({
  secret,
  redirectUri,
  ttlSeconds,
  oidc,
  accounts,
  sessions,
  audit,
  bezahlPfad,
  postLoginPath = "/",
  postLogoutUrl,
  applyTenantIdentity = () => Promise.resolve(),
  loginCookieTtlSeconds = DEFAULT_LOGIN_COOKIE_TTL_SECONDS,
  devLoginEnabled,
}: Anmeldedienste): Router {
  const zielNachAnmeldung = (auswahl: Auswahl) => (auswahl.tarif && bezahlPfad ? bezahlPfad(auswahl) : postLoginPath);
  const router = Router();
  const begrenzer = createRateLimiter(config.safety.rateLimitPerMin);

  async function mintSession(
    res: Response,
    { sub, email, firstName, lastName, sprache, workosSessionId }: Angemeldeter,
  ): Promise<{ tenantId: string }> {
    const { tenantId } = await accounts.upsertOnFirstLogin({ sub, email, ...(sprache && { sprache }) });
    if (firstName || lastName) await applyTenantIdentity(tenantId, { firstName, lastName });
    const { id } = await sessions.create({ sub, tenantId, ttlSeconds, workosSessionId });
    setzeSitzungsCookie(res, { id, secret, ttlSeconds });
    return { tenantId };
  }

  async function beginneAnmeldung(req: Request, res: Response): Promise<void> {
    const { verifier, challenge } = makePkce();
    const stateToken = crypto.randomBytes(RANDOM_BYTES).toString("base64url");
    const gewaehlt = stateMitAuswahl(stateToken, auswahlFuerAnmeldung(req, secret));
    const state = req.query[RETRY_PARAM] === "1" ? markRetryState(gewaehlt) : gewaehlt;
    const nonce = crypto.randomBytes(RANDOM_BYTES).toString("base64url");
    setCookies(res, [
      ["pkce_verifier", signValue(verifier, secret), loginCookieTtlSeconds],
      ["oauth_state", signValue(state, secret), loginCookieTtlSeconds],
      ["oidc_nonce", signValue(nonce, secret), loginCookieTtlSeconds],
    ]);
    try {
      const url = await oidc.authorizeUrl({ challenge, state, redirectUri });
      res.redirect(HTTP_FOUND, url);
    } catch {
      clearCookies(res, LOGIN_FLOW_COOKIE_NAMES);
      res.status(HTTP_SERVER_ERROR).send(ERROR_LOGIN_FAILED);
    }
  }

  async function beendeAnmeldung(req: Request, res: Response): Promise<void> {
    const signedState = readCookie(req, "oauth_state");
    if (signedState === null) {
      recoverLogin(req, res);
      return;
    }
    const stateFromCookie = verifyValue(signedState, secret);
    const nonce = readSignedCookie(req, "oidc_nonce", secret);
    const verifier = readSignedCookie(req, "pkce_verifier", secret);
    const code = NICHTLEERER_TEXT.safeParse(req.query["code"]);
    if (!stateFromCookie || stateFromCookie !== req.query["state"] || !nonce || !verifier || !code.success) {
      rejectCsrf(res);
      return;
    }

    try {
      const { claims, workosSessionId } = await oidc.exchange({ code: code.data, verifier });
      const { tenantId } = await mintSession(res, { ...claims, workosSessionId });
      await audit.record({ actorSub: claims.sub, tenantId, action: "login" });
      clearCookies(res, [...LOGIN_FLOW_COOKIE_NAMES, AUSWAHL_COOKIE]);
      res.redirect(HTTP_FOUND, zielNachAnmeldung(AUSWAHL_IM_STATE.parse(stateFromCookie)));
    } catch {
      clearCookies(res, LOGIN_FLOW_COOKIE_NAMES);
      res.status(HTTP_UNAUTHORIZED).send(ERROR_LOGIN_FAILED);
    }
  }

  async function meldeTestkontoAn(req: Request, res: Response): Promise<void> {
    await mintSession(res, DEV_LOGIN_SCHEMA.parse(req.body));
    res.redirect(HTTP_FOUND, postLoginPath);
  }

  router.get(LOGIN_ROUTE, begrenzer, (req, res, next) => {
    beginneAnmeldung(req, res).catch(next);
  });
  router.get("/auth/callback", begrenzer, (req, res, next) => {
    beendeAnmeldung(req, res).catch(next);
  });
  router.post("/auth/logout", (req, res, next) => {
    meldeAb({ secret, sessions, oidc, postLogoutUrl, loginCookieTtlSeconds }, req, res).catch(next);
  });
  if (devLoginEnabled) {
    router.post("/auth/dev-login", (req, res) => {
      meldeTestkontoAn(req, res).catch(() => {
        res.status(HTTP_SERVER_ERROR).send("dev-login fehlgeschlagen");
      });
    });
  }

  return router;
}

export async function resolveWebSession(
  { secret, sessions, accounts }: Sitzungspruefung,
  req: Request,
): Promise<Websitzung | null> {
  const sessionId = readSignedCookie(req, SESSION_COOKIE_NAME, secret);
  if (!sessionId) return null;
  const row = await sessions.get(sessionId);
  if (!row || row.invalidated_at != null || new Date(row.expires_at) <= new Date(jetztMs())) return null;
  const acct = await accounts.resolve(row.sub);
  if (!acct) return null;
  return { acct, sub: row.sub };
}

const tenantContextOf = ({ acct, sub }: Websitzung) => ({
  tenantId: acct.tenantId,
  sub,
  role: acct.role,
  email: acct.email,
  status: acct.status,
  kaufUnbestaetigt: acct.kaufUnbestaetigt,
});

const PENDING_ALLOWED_STATUS = Object.freeze(
  new Set<string>([TENANT_STATUS.ACTIVE, TENANT_STATUS.SUSPENDED]),
);

function webAuthWithStatusGate(statusAllowed: (status: string) => boolean, { besucherErlaubt = false } = {}) {
  return function makeWebAuthMiddleware(deps: Sitzungspruefung): RequestHandler {
    async function pruefeZugang(req: Request, res: Response, next: NextFunction): Promise<void> {
      const ctx = await resolveWebSession(deps, req);
      if (!ctx && besucherErlaubt) {
        next();
        return;
      }
      if (!ctx) {
        auditAuthFailed(req, AUTH_FAILED_GRUND.NO_SESSION);
        antworteFehler(res, HTTP_UNAUTHORIZED, "unauthorized");
        return;
      }
      if (!statusAllowed(ctx.acct.status)) {
        auditAuthFailed(req, AUTH_FAILED_GRUND.NOT_ACTIVE);
        antworteFehler(res, HTTP_FORBIDDEN, "forbidden");
        return;
      }
      Object.assign(req, { tenant: tenantContextOf(ctx) });
      next();
    }
    function webAuthGateMiddleware(req: Request, res: Response, next: NextFunction): void {
      pruefeZugang(req, res, next).catch(next);
    }
    if (!besucherErlaubt) return webAuthGateMiddleware;
    return function besucherOderKundeMiddleware(req: Request, res: Response, next: NextFunction): void {
      webAuthGateMiddleware(req, res, next);
    };
  };
}

export const webAuth = webAuthWithStatusGate((status) => status === TENANT_STATUS.ACTIVE);

const pendingErlaubt = (status: string) => PENDING_ALLOWED_STATUS.has(status);

export const webAuthAllowPending = webAuthWithStatusGate(pendingErlaubt);

export const webAuthOderBesucher = webAuthWithStatusGate(pendingErlaubt, { besucherErlaubt: true });

const RECHTE = z.object({
  tenant: z.object({
    role: z.string().nullish(),
    email: z.string().nullish(),
    kaufUnbestaetigt: z.boolean().nullish(),
  }),
});
const HANDELNDER = z.object({ tenant: z.object({ sub: z.string() }) });

const nurWenn = (darf: typeof istBetreiber) => ({ adminEmails }: { adminEmails: string[] }) =>
  function adminOnlyMiddleware(req: Request, res: Response, next: NextFunction): void {
    if (!darf(RECHTE.safeParse(req).data?.tenant, adminEmails)) {
      auditAuthFailed(req, AUTH_FAILED_GRUND.NOT_ADMIN);
      antworteFehler(res, HTTP_FORBIDDEN, "forbidden");
      return;
    }
    next();
  };

export const adminOnly = nurWenn(istBetreiber);

export const nurEingetragene = nurWenn(istEingetragen);

function meldeAdminFehler(was: string, res: Response): (fehler: unknown) => void {
  return (fehler) => {
    console.error(`[admin] ${was}`, fehlerText(fehler));
    antworteFehler(res, HTTP_SERVER_ERROR, "internal_error");
  };
}

export function makeAdminRoutes({ accounts, sessions, audit, webAuthMw, adminMw, store }: Freigabedienste): Router {
  async function zeigeKunden(res: Response): Promise<void> {
    res.json({ tenants: await accounts.listTenants() });
  }

  async function schalteFrei(req: KundenAnfrage, res: Response): Promise<void> {
    const { sub } = HANDELNDER.parse(req).tenant;
    const tenantId = req.params.id;
    if (!(await accounts.setStatus(tenantId, TENANT_STATUS.ACTIVE))) {
      antworteFehler(res, HTTP_NOT_FOUND, "tenant_not_found");
      return;
    }
    await store.clearSuspendedAt(tenantId);
    await audit.record({ actorSub: sub, tenantId, action: "tenant_approve" });
    res.json({ tenantId, status: TENANT_STATUS.ACTIVE });
  }

  async function sperre(req: KundenAnfrage, res: Response): Promise<void> {
    const { sub } = HANDELNDER.parse(req).tenant;
    const tenantId = req.params.id;
    if (!(await accounts.setStatus(tenantId, TENANT_STATUS.SUSPENDED))) {
      antworteFehler(res, HTTP_NOT_FOUND, "tenant_not_found");
      return;
    }
    await sessions.invalidateByTenant(tenantId);
    await audit.record({ actorSub: sub, tenantId, action: "tenant_suspend" });
    res.json({ tenantId, status: TENANT_STATUS.SUSPENDED });
  }

  const router = Router();
  router.get("/api/admin/tenants", webAuthMw, adminMw, (_req, res) => {
    zeigeKunden(res).catch(meldeAdminFehler("list", res));
  });
  router.post("/api/admin/tenants/:id/approve", webAuthMw, adminMw, (req: KundenAnfrage, res) => {
    schalteFrei(req, res).catch(meldeAdminFehler("approve", res));
  });
  router.post("/api/admin/tenants/:id/suspend", webAuthMw, adminMw, (req: KundenAnfrage, res) => {
    sperre(req, res).catch(meldeAdminFehler("suspend", res));
  });
  return router;
}
