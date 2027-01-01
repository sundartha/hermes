import crypto from "crypto";
import { Router } from "express";
import { z } from "zod";
import { EMAIL_HINDERNIS, tenantIdForSubject, TENANT_STATUS, isKnownPlanSlug } from "../begriffe/eingang.ts";
import {
  safeEqual,
  auditAuthFailed,
  AUTH_FAILED_GRUND,
  pruefeKoerper,
  anfrage,
  jetztMs,
  MS_PER_DAY,
  MS_PER_SECOND,
  fristSignal,
  createRateLimiter,
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
  HTTP_FOUND,
  HTTP_NOT_FOUND,
  HTTP_NO_CONTENT,
  HTTP_OK,
  HTTP_SERVER_ERROR,
  HTTP_UNAUTHORIZED,
  normalizeEmail,
} from "../utils/eingang.ts";
import { kaufBestaetigen } from "../kundendaten/eingang.ts";
import { inEigenerTransaktion } from "../store/eingang.js";
import { resolveOnboardCountry, tenantGeoForCountry } from "./geo/resolve.ts";
import { config } from "../config.ts";
import { istBetreiber, istEingetragen } from "./betreiber.ts";
import { SESSION_AUFBEWAHRUNG_TAGE } from "./session-aufbewahrung.ts";

const GRUND = "Der Kunde entsteht erst in dieser Transaktion, eine Ablehnung nimmt ihn zurück";
const RANDOM_BYTES = 16;
const PKCE_VERIFIER_BYTES = 32;
const JWT_TEILE = 3;
const DEFAULT_LOGIN_COOKIE_TTL_SECONDS = 1800;
export const LOGIN_ROUTE = "/auth/login";
const RETRY_PARAM = "retry";
const STATE_RETRY_MARKER = "~retry";
const markRetryState = (token) => token + STATE_RETRY_MARKER;
const isRetryState = (state) => String(state ?? "").endsWith(STATE_RETRY_MARKER);
const STATE_TRENNER = "~";
const GUTSCHEIN_VORSILBE = "g.";
const GUTSCHEIN = z.string().regex(/^[A-Za-z0-9_-]{1,500}$/);
function gepruefteAuswahl({ tarif, gutschein }) {
  if (!isKnownPlanSlug(tarif)) return {};
  const code = GUTSCHEIN.safeParse(gutschein);
  return { tarif, ...(code.success && { gutschein: code.data }) };
}
const stateMitAuswahl = (token, { tarif, gutschein }) =>
  [token, tarif, gutschein && `${GUTSCHEIN_VORSILBE}${gutschein}`].join(STATE_TRENNER);
const AUSWAHL_IM_STATE = z
  .string()
  .catch("")
  .transform((state) => {
    const teile = state.split(STATE_TRENNER);
    const gutschein = teile.find((teil) => teil.startsWith(GUTSCHEIN_VORSILBE))?.slice(GUTSCHEIN_VORSILBE.length);
    return gepruefteAuswahl({ tarif: teile.find(isKnownPlanSlug), gutschein });
  });
function anmeldePfad(auswahl, { neustart = false } = {}) {
  const abfrage = new URLSearchParams({ ...auswahl, ...(neustart && { [RETRY_PARAM]: "1" }) }).toString();
  return abfrage ? `${LOGIN_ROUTE}?${abfrage}` : LOGIN_ROUTE;
}
const sessionExpiredPage = (anmeldeLink) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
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

const b64url = (buf) => buf.toString("base64url");

export function signValue(value, secret) {
  const sig = crypto.createHmac("sha256", secret).update(value).digest("base64url");
  return `${value}.${sig}`;
}
export function verifyValue(signed, secret) {
  const i = String(signed).lastIndexOf(".");
  if (i < 1) return null;
  const value = signed.slice(0, i),
    sig = signed.slice(i + 1);
  const expected = crypto.createHmac("sha256", secret).update(value).digest("base64url");
  return safeEqual(sig, expected) ? value : null;
}

export function makePkce() {
  const verifier = b64url(crypto.randomBytes(PKCE_VERIFIER_BYTES));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

function readCookie(req, name) {
  const header = req.headers.cookie || "";
  for (const part of header.split("; ")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    if (part.slice(0, i) === name) {
      try {
        return decodeURIComponent(part.slice(i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function cookieAttrs(name, value, maxAge) {
  const encoded = encodeURIComponent(value ?? "");
  const age = value === null ? 0 : maxAge;
  return `${name}=${encoded}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${age}`;
}

function setCookies(res, entries) {
  for (const [name, value, maxAge] of entries) {
    res.append("Set-Cookie", cookieAttrs(name, value, maxAge));
  }
}

function clearCookies(res, names) {
  for (const name of names) {
    res.append("Set-Cookie", cookieAttrs(name, null, 0));
  }
}

export const SESSION_COOKIE_NAME = "__Host-session";
export const KAUF_COOKIE = "__Host-kauf";
const AUSWAHL_COOKIE = "__Host-auswahl";

const LOGIN_FLOW_COOKIE_NAMES = ["pkce_verifier", "oauth_state", "oidc_nonce"];

const SITZUNG_ABMELDBAR_SEKUNDEN = (SESSION_AUFBEWAHRUNG_TAGE * MS_PER_DAY) / MS_PER_SECOND;

export function setzeSitzungsCookie(res, { id, secret, ttlSeconds }) {
  const cookieSekunden = ttlSeconds + SITZUNG_ABMELDBAR_SEKUNDEN;
  res.append("Set-Cookie", cookieAttrs(SESSION_COOKIE_NAME, signValue(id, secret), cookieSekunden));
}

export function readSignedCookie(req, name, secret) {
  const raw = readCookie(req, name);
  return raw ? verifyValue(raw, secret) : null;
}

function auswahlFuerAnmeldung(req, secret) {
  const ausDemLink = gepruefteAuswahl(req.query);
  return ausDemLink.tarif ? ausDemLink : AUSWAHL_IM_STATE.parse(readSignedCookie(req, AUSWAHL_COOKIE, secret));
}

function merkeAuswahl(res, auswahl, { secret, ttlSeconds }) {
  const wert = auswahl.tarif ? signValue(stateMitAuswahl("", auswahl), secret) : null;
  setCookies(res, [[AUSWAHL_COOKIE, wert, ttlSeconds]]);
}

function rejectCsrf(res) {
  return res.status(HTTP_BAD_REQUEST).send(ERROR_CSRF_STATE_INVALID);
}

function recoverLogin(req, res) {
  const auswahl = AUSWAHL_IM_STATE.parse(req.query.state);
  if (isRetryState(req.query.state)) return res.status(HTTP_OK).send(sessionExpiredPage(anmeldePfad(auswahl)));
  return res.redirect(HTTP_FOUND, anmeldePfad(auswahl, { neustart: true }));
}

export function makeWebAuthRoutes(deps) {
  const { secret, redirectUri, ttlSeconds, oidc, accounts, sessions, audit, bezahlPfad } = deps;
  const postLoginPath = deps.postLoginPath || "/";
  const postLogoutUrl = deps.postLogoutUrl;
  const zielNachAnmeldung = (auswahl) => (auswahl.tarif && bezahlPfad ? bezahlPfad(auswahl) : postLoginPath);
  const applyTenantIdentity = deps.applyTenantIdentity || (async () => {});
  const loginCookieTtlSeconds = deps.loginCookieTtlSeconds ?? DEFAULT_LOGIN_COOKIE_TTL_SECONDS;
  const router = Router();
  const begrenzer = createRateLimiter(config.safety.rateLimitPerMin);

  async function mintSession(res, { sub, email, firstName, lastName, sprache, workosSessionId }) {
    const { tenantId } = await accounts.upsertOnFirstLogin({ sub, email, ...(sprache && { sprache }) });
    if (firstName || lastName) await applyTenantIdentity(tenantId, { firstName, lastName });
    const { id } = await sessions.create({ sub, tenantId, ttlSeconds, workosSessionId });
    setzeSitzungsCookie(res, { id, secret, ttlSeconds });
    return { tenantId, id };
  }

  router.get(LOGIN_ROUTE, begrenzer, async (req, res) => {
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
  });

  router.get("/auth/callback", begrenzer, async (req, res) => {
    const signedState = readCookie(req, "oauth_state");
    if (signedState === null) return recoverLogin(req, res);
    const stateFromCookie = verifyValue(signedState, secret);
    if (!stateFromCookie || stateFromCookie !== req.query.state) {
      return rejectCsrf(res);
    }

    const nonce = readSignedCookie(req, "oidc_nonce", secret);
    if (!nonce) {
      return rejectCsrf(res);
    }

    const verifier = readSignedCookie(req, "pkce_verifier", secret);

    const code = NICHTLEERER_TEXT.safeParse(req.query.code);
    if (!verifier || !code.success) {
      return rejectCsrf(res);
    }

    try {
      const { claims, workosSessionId } = await oidc.exchange({ code: code.data, verifier });
      const { tenantId } = await mintSession(res, {
        sub: claims.sub,
        email: claims.email,
        firstName: claims.firstName,
        lastName: claims.lastName,
        sprache: claims.sprache,
        workosSessionId,
      });
      await audit.record({ actorSub: claims.sub, tenantId, action: "login" });
      clearCookies(res, [...LOGIN_FLOW_COOKIE_NAMES, AUSWAHL_COOKIE]);
      res.redirect(HTTP_FOUND, zielNachAnmeldung(AUSWAHL_IM_STATE.parse(stateFromCookie)));
    } catch {
      clearCookies(res, LOGIN_FLOW_COOKIE_NAMES);
      res.status(HTTP_UNAUTHORIZED).send(ERROR_LOGIN_FAILED);
    }
  });

  router.post("/auth/logout", async (req, res) => {
    const sessionId = readSignedCookie(req, SESSION_COOKIE_NAME, secret);
    let workosSessionId = null;
    if (sessionId) {
      const row = await sessions.get(sessionId);
      workosSessionId = row ? row.workosSessionId : null;
      await sessions.invalidateById(sessionId);
    }
    clearCookies(res, [SESSION_COOKIE_NAME, KAUF_COOKIE]);
    merkeAuswahl(res, gepruefteAuswahl(req.body ?? {}), { secret, ttlSeconds: loginCookieTtlSeconds });
    if (!workosSessionId) return res.status(HTTP_NO_CONTENT).end();
    res
      .status(HTTP_OK)
      .json({ logoutUrl: oidc.sessionLogoutUrl({ workosSessionId, returnTo: postLogoutUrl }) });
  });

  if (deps.devLoginEnabled) {
    router.post("/auth/dev-login", async (req, res) => {
      try {
        const { sub, email } = pruefeKoerper(res, { schema: DEV_LOGIN_SCHEMA }, req.body);
        await mintSession(res, { sub, email });
        res.redirect(HTTP_FOUND, postLoginPath);
      } catch {
        res.status(HTTP_SERVER_ERROR).send("dev-login fehlgeschlagen");
      }
    });
  }

  return router;
}

export function claimsFromPayload(payload) {
  const email = payload.email_verified === true ? (payload.email ?? null) : null;
  const claims = { sub: payload.sub, email };
  if (typeof payload.firstName === "string" && payload.firstName)
    claims.firstName = payload.firstName;
  if (typeof payload.lastName === "string" && payload.lastName) claims.lastName = payload.lastName;
  if (payload.locale) claims.sprache = payload.locale;
  return claims;
}

function sidFromAccessToken(accessToken) {
  if (typeof accessToken !== "string" || !accessToken) return null;
  const parts = accessToken.split(".");
  if (parts.length !== JWT_TEILE) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return typeof payload.sid === "string" && payload.sid ? payload.sid : null;
  } catch {
    return null;
  }
}

const CODETAUSCH_FRIST_MS = 10_000;

export function makeOidc(config, { _fetch = anfrage } = {}) {
  const authorizeEndpoint = `${config.auth.workosApiBase}/user_management/authorize`;
  const authenticateEndpoint = `${config.auth.workosApiBase}/user_management/authenticate`;

  return {
    async authorizeUrl({ challenge, state, redirectUri }) {
      const params = new URLSearchParams({
        response_type: "code",
        client_id: config.auth.oidcClientId,
        redirect_uri: redirectUri,
        provider: "authkit",
        code_challenge: challenge,
        code_challenge_method: "S256",
        state,
      });
      return `${authorizeEndpoint}?${params}`;
    },

    async exchange({ code, verifier }) {
      const response = await _fetch(authenticateEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          client_id: config.auth.oidcClientId,
          client_secret: config.auth.oidcClientSecret,
        }),
        signal: fristSignal(CODETAUSCH_FRIST_MS),
        fristMs: CODETAUSCH_FRIST_MS,
      });
      if (!response.ok) throw new Error(`authenticate HTTP ${response.status}`);
      const data = await response.json();
      const user = data && data.user;
      if (!user || typeof user !== "object")
        throw new Error("authenticate: user fehlt in der Antwort");
      if (typeof user.id !== "string" || !user.id)
        throw new Error("authenticate: user.id fehlt in der Antwort");
      return {
        claims: claimsFromPayload({
          sub: user.id,
          email: user.email,
          email_verified: user.email_verified,
          firstName: user.first_name,
          lastName: user.last_name,
          locale: user.locale,
        }),
        workosSessionId: sidFromAccessToken(data.access_token),
      };
    },

    sessionLogoutUrl({ workosSessionId, returnTo }) {
      const params = new URLSearchParams({ session_id: workosSessionId });
      if (returnTo) params.set("return_to", returnTo);
      return `${config.auth.workosApiBase}/user_management/sessions/logout?${params}`;
    },
  };
}

async function offenerMandantZurEmail(client, email) {
  const { rows } = await client.query(
    `SELECT a.tenant_id FROM account a JOIN tenant t ON t.id = a.tenant_id
     WHERE a.email = $1 AND t.status <> $2 ORDER BY a.created_at ASC LIMIT 1`,
    [email, TENANT_STATUS.CLOSED],
  );
  return rows[0]?.tenant_id ?? null;
}

const emailSperren = (client, email) => client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [email]);

async function resolveOrCreateTenant(client, { sub, email, geo }) {
  await emailSperren(client, email);
  const vorhanden = await offenerMandantZurEmail(client, email);
  if (vorhanden) return { tenantId: vorhanden, neu: false };
  const tenantId = tenantIdForSubject(sub);
  const { rows } = await client.query(
    `INSERT INTO tenant (id, status, idp_subject, country, timezone)
     VALUES ($1, '${TENANT_STATUS.SUSPENDED}', $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET idp_subject = EXCLUDED.idp_subject
     RETURNING (xmax = 0) AS neu`,
    [tenantId, sub, geo.country, geo.timezone],
  );
  return { tenantId, neu: rows[0].neu };
}

async function kontoSchreiben(client, { sub, tenantId, email, kaufUnbestaetigt = false }) {
  await client.query(
    `INSERT INTO account (sub, tenant_id, email, role, kauf_unbestaetigt)
     VALUES ($1, $2, $3, 'member', $4)
     ON CONFLICT (sub) DO UPDATE SET email = EXCLUDED.email`,
    [sub, tenantId, email, kaufUnbestaetigt],
  );
}

async function stripeKundeEintragen(client, { tenantId, stripeKunde }) {
  const { rows } = await client.query(
    `UPDATE tenant SET stripe_customer_id = $2
     WHERE id = $1 AND status <> $3 AND (stripe_customer_id IS NULL OR stripe_customer_id = $2) RETURNING id`,
    [tenantId, stripeKunde, TENANT_STATUS.CLOSED],
  );
  return rows.length > 0;
}

async function selectAccountAuth(client, sub, { sperren = false } = {}) {
  const { rows } = await client.query(
    `SELECT a.sub, a.email, a.role, a.tenant_id AS "tenantId", a.kauf_unbestaetigt AS "kaufUnbestaetigt", t.status
     FROM account a JOIN tenant t ON t.id = a.tenant_id WHERE a.sub = $1${sperren ? " FOR UPDATE OF a" : ""}`,
    [sub],
  );
  return rows[0] || null;
}

function inTransaktion(runner, arbeit) {
  const speichern = (ergebnis) => ergebnis !== null;
  return runner.withClient((client) =>
    inEigenerTransaktion(client, { grund: GRUND, speichern }, () => arbeit(client)),
  );
}

async function kontoAusKaufSchreiben(client, { sub, email, stripeKunde, sprache }, { geo, willkommenVormerken }) {
  const { tenantId, neu } = await resolveOrCreateTenant(client, { sub, email, geo });
  if (neu) await kontoSchreiben(client, { sub, tenantId, email, kaufUnbestaetigt: true });
  const konto = await selectAccountAuth(client, sub);
  if (konto?.tenantId !== tenantId) return null;
  if (!(await stripeKundeEintragen(client, { tenantId, stripeKunde }))) return null;
  if (neu) await willkommenVormerken?.(client, { tenantId, sprache });
  return { tenantId };
}

async function sitzungEintragen(client, { sub, tenantId, ttlSeconds, workosSessionId = null }) {
  const id = crypto.randomUUID();
  await client.query(
    `INSERT INTO session (id, sub, tenant_id, expires_at, workos_session_id)
     VALUES ($1, $2, $3, now() + ($4 || ' seconds')::interval, $5)`,
    [id, sub, tenantId, String(ttlSeconds), workosSessionId],
  );
  return { id };
}

async function sitzungAusKaufSchreiben(client, { tenantId, ttlSeconds }) {
  const { rows } = await client.query(
    "SELECT sub FROM account WHERE tenant_id = $1 AND kauf_unbestaetigt ORDER BY created_at, sub LIMIT 1 FOR UPDATE",
    [tenantId],
  );
  return rows[0] ? sitzungEintragen(client, { sub: rows[0].sub, tenantId, ttlSeconds }) : null;
}

async function emailBerichtigenSchreiben(client, { sub, email }, beimAnbieter) {
  await emailSperren(client, email);
  const konto = await selectAccountAuth(client, sub, { sperren: true });
  if (!konto?.kaufUnbestaetigt) return { hindernis: EMAIL_HINDERNIS.BESTAETIGT };
  const mandantZurEmail = (gesucht) => offenerMandantZurEmail(client, gesucht);
  const hindernis = await beimAnbieter({ tenantId: konto.tenantId, mandantZurEmail });
  if (!hindernis) await client.query("UPDATE account SET email = $2 WHERE sub = $1", [sub, email]);
  return { hindernis };
}

async function kontenDesMandanten(client, tenantId) {
  const { rows } = await client.query(
    `SELECT sub, email FROM account WHERE tenant_id = $1 ORDER BY created_at DESC, sub ASC`,
    [tenantId],
  );
  return rows;
}

export function newestAccountIfUnanimousEmail(rows) {
  if (rows.length === 0) return null;
  const [newest] = rows;
  const email = normalizeEmail(newest.email);
  if (!rows.every((row) => normalizeEmail(row.email) === email)) return null;
  return { sub: newest.sub, email: newest.email };
}

export function makeAccounts(runner, { defaultCountry, willkommenVormerken } = {}) {
  const signupGeo = tenantGeoForCountry(resolveOnboardCountry({ fallbackCountry: defaultCountry }));
  const transaktion = (arbeit) => inTransaktion(runner, arbeit);
  return {
    async upsertOnFirstLogin({ sub, email, sprache }) {
      const normalizedEmail = normalizeEmail(email);
      if (!normalizedEmail) {
        console.warn("[web-auth] Login abgelehnt: Email nicht verifiziert");
        throw new Error("login rejected: verified email required");
      }
      return transaktion(async (client) => {
        const { tenantId, neu } = await resolveOrCreateTenant(client, { sub, email: normalizedEmail, geo: signupGeo });
        await kontoSchreiben(client, { sub, tenantId, email: normalizedEmail });
        const row = await selectAccountAuth(client, sub);
        await kaufBestaetigen(client, row.tenantId);
        if (neu && row.tenantId === tenantId) await willkommenVormerken?.(client, { tenantId, sprache });
        return { tenantId: row.tenantId, status: row.status, role: row.role };
      });
    },

    async kontoAusKauf(kauf) {
      return transaktion((client) => kontoAusKaufSchreiben(client, kauf, { geo: signupGeo, willkommenVormerken }));
    },

    async sitzungAusKauf(angaben) {
      return transaktion((client) => sitzungAusKaufSchreiben(client, angaben));
    },

    async emailBerichtigen(angaben, beimAnbieter) {
      return transaktion((client) => emailBerichtigenSchreiben(client, angaben, beimAnbieter));
    },

    async mandantZurEmail(email) {
      return runner.withClient((client) => offenerMandantZurEmail(client, email));
    },

    async resolve(sub) {
      return runner.withClient((client) => selectAccountAuth(client, sub));
    },

    async accountByTenant(tenantId) {
      return newestAccountIfUnanimousEmail(await runner.withClient((client) => kontenDesMandanten(client, tenantId)));
    },

    async hatKonto(tenantId) {
      return (await runner.withClient((client) => kontenDesMandanten(client, tenantId))).length > 0;
    },

    async accountsForOrphanReconcile() {
      return runner.withClient(async (client) => {
        const { rows } = await client.query(
          `SELECT t.id AS "tenantId", t.idp_subject AS "idpSubject",
                  a.sub, a.email, a.created_at AS "createdAt"
             FROM tenant t JOIN account a ON a.tenant_id = t.id
            WHERE t.id IN (SELECT tenant_id FROM account GROUP BY tenant_id HAVING count(*) > 1)
               OR (t.idp_subject IS NOT NULL
                   AND t.idp_subject NOT IN (SELECT sub FROM account WHERE tenant_id = t.id))
            ORDER BY t.id, a.created_at`,
        );
        return rows;
      });
    },

    async dropAccount(sub) {
      return runner.withClient(async (client) => {
        const { rows } = await client.query(`DELETE FROM account WHERE sub = $1 RETURNING sub`, [sub]);
        return rows.length > 0;
      });
    },

    async setIdpSubject(tenantId, sub) {
      return runner.withClient(async (client) => {
        const { rows } = await client.query(
          `UPDATE tenant SET idp_subject = $1 WHERE id = $2 RETURNING id`,
          [sub, tenantId],
        );
        return rows.length > 0;
      });
    },

    async setStatus(tenantId, status) {
      return runner.withClient(async (client) => {
        const { rows } = await client.query(`UPDATE tenant SET status = $1 WHERE id = $2 RETURNING id`, [
          status,
          tenantId,
        ]);
        return rows.length > 0;
      });
    },

    async listTenants() {
      return runner.withClient(async (client) => {
        const { rows } = await client.query(
          `SELECT id, status, created_at AS "createdAt" FROM tenant ORDER BY created_at`,
        );
        return rows;
      });
    },

    async setRole(email, role) {
      return runner.withClient(async (client) => {
        const { rows } = await client.query(
          `UPDATE account SET role = $1 WHERE email = $2 RETURNING sub`,
          [role, email],
        );
        return rows.length > 0;
      });
    },
  };
}

export async function resolveWebSession({ secret, sessions, accounts }, req) {
  const sessionId = readSignedCookie(req, SESSION_COOKIE_NAME, secret);
  if (!sessionId) return null;
  const row = await sessions.get(sessionId);
  if (!row || row.invalidated_at != null || new Date(row.expires_at) <= new Date(jetztMs())) return null;
  const acct = await accounts.resolve(row.sub);
  if (!acct) return null;
  return { acct, sub: row.sub };
}

const tenantContextOf = ({ acct, sub }) => ({
  tenantId: acct.tenantId,
  sub,
  role: acct.role,
  email: acct.email,
  status: acct.status,
  kaufUnbestaetigt: acct.kaufUnbestaetigt,
});

const PENDING_ALLOWED_STATUS = Object.freeze(
  new Set([TENANT_STATUS.ACTIVE, TENANT_STATUS.SUSPENDED]),
);

function webAuthWithStatusGate(statusAllowed, { besucherErlaubt = false } = {}) {
  return function makeWebAuthMiddleware(deps) {
    async function webAuthGateMiddleware(req, res, next) {
      try {
        const ctx = await resolveWebSession(deps, req);
        if (!ctx && besucherErlaubt) return next();
        if (!ctx) {
          auditAuthFailed(req, AUTH_FAILED_GRUND.NO_SESSION);
          return res.status(HTTP_UNAUTHORIZED).json({ error: "unauthorized" });
        }
        if (!statusAllowed(ctx.acct.status)) {
          auditAuthFailed(req, AUTH_FAILED_GRUND.NOT_ACTIVE);
          return res.status(HTTP_FORBIDDEN).json({ error: "forbidden" });
        }
        Object.assign(req, { tenant: tenantContextOf(ctx) });
        next();
      } catch (err) {
        next(err);
      }
    }
    if (!besucherErlaubt) return webAuthGateMiddleware;
    return function besucherOderKundeMiddleware(req, res, next) {
      return webAuthGateMiddleware(req, res, next);
    };
  };
}

export const webAuth = webAuthWithStatusGate((status) => status === TENANT_STATUS.ACTIVE);

const pendingErlaubt = (status) => PENDING_ALLOWED_STATUS.has(status);

export const webAuthAllowPending = webAuthWithStatusGate(pendingErlaubt);

export const webAuthOderBesucher = webAuthWithStatusGate(pendingErlaubt, { besucherErlaubt: true });

const nurWenn = (darf) => ({ adminEmails }) =>
  function adminOnlyMiddleware(req, res, next) {
    if (!darf(req.tenant, adminEmails)) {
      auditAuthFailed(req, AUTH_FAILED_GRUND.NOT_ADMIN);
      return res.status(HTTP_FORBIDDEN).json({ error: "forbidden" });
    }
    next();
  };

export const adminOnly = nurWenn(istBetreiber);

export const nurEingetragene = nurWenn(istEingetragen);

export function makeAdminRoutes({ accounts, sessions, audit, webAuthMw, adminMw, store }) {
  const router = Router();
  router.get("/api/admin/tenants", webAuthMw, adminMw, async (req, res) => {
    try {
      res.json({ tenants: await accounts.listTenants() });
    } catch (fehler) {
      console.error("[admin] list", fehler.message);
      res.status(HTTP_SERVER_ERROR).json({ error: "internal_error" });
    }
  });
  router.post("/api/admin/tenants/:id/approve", webAuthMw, adminMw, async (req, res) => {
    try {
      const ok = await accounts.setStatus(req.params.id, TENANT_STATUS.ACTIVE);
      if (!ok) return res.status(HTTP_NOT_FOUND).json({ error: "tenant_not_found" });
      await store.clearSuspendedAt(req.params.id);
      await audit.record({
        actorSub: req.tenant.sub,
        tenantId: req.params.id,
        action: "tenant_approve",
      });
      res.json({ tenantId: req.params.id, status: TENANT_STATUS.ACTIVE });
    } catch (fehler) {
      console.error("[admin] approve", fehler.message);
      res.status(HTTP_SERVER_ERROR).json({ error: "internal_error" });
    }
  });
  router.post("/api/admin/tenants/:id/suspend", webAuthMw, adminMw, async (req, res) => {
    try {
      const ok = await accounts.setStatus(req.params.id, TENANT_STATUS.SUSPENDED);
      if (!ok) return res.status(HTTP_NOT_FOUND).json({ error: "tenant_not_found" });
      await sessions.invalidateByTenant(req.params.id);
      await audit.record({
        actorSub: req.tenant.sub,
        tenantId: req.params.id,
        action: "tenant_suspend",
      });
      res.json({ tenantId: req.params.id, status: TENANT_STATUS.SUSPENDED });
    } catch (fehler) {
      console.error("[admin] suspend", fehler.message);
      res.status(HTTP_SERVER_ERROR).json({ error: "internal_error" });
    }
  });
  return router;
}

export function makeSessions(runner) {
  return {
    async create(angaben) {
      return runner.withClient((client) => sitzungEintragen(client, angaben));
    },

    async get(id) {
      return runner.withClient(async (client) => {
        const { rows } = await client.query(
          `SELECT id, sub, tenant_id AS "tenantId", expires_at, invalidated_at,
                  workos_session_id AS "workosSessionId"
           FROM session WHERE id = $1`,
          [id],
        );
        return rows[0] || null;
      });
    },

    async invalidateById(id) {
      return runner.withClient((client) =>
        client.query(
          `UPDATE session SET invalidated_at = now() WHERE id = $1 AND invalidated_at IS NULL`,
          [id],
        ),
      );
    },

    async invalidateByTenant(tenantId) {
      return runner.withClient((client) =>
        client.query(
          `UPDATE session SET invalidated_at = now() WHERE tenant_id = $1 AND invalidated_at IS NULL`,
          [tenantId],
        ),
      );
    },
  };
}
