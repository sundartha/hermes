import crypto from "crypto";
import { z } from "zod";
import { anfrage, fristSignal } from "../utils/eingang.ts";

const PKCE_VERIFIER_BYTES = 32;
const CODETAUSCH_FRIST_MS = 10_000;

const NICHTLEERER_TEXT = z.string().min(1);
const PROFILFELD = z.string().nullish().catch(null);
const ANTWORT = z.object({ user: z.object({}).passthrough(), access_token: z.unknown() });
const NUTZER = z.object({
  id: NICHTLEERER_TEXT,
  email: PROFILFELD,
  email_verified: z.unknown(),
  first_name: PROFILFELD,
  last_name: PROFILFELD,
  locale: PROFILFELD,
});
const ZUGRIFFSTOKEN = z.string().transform((token) => token.split(".")).pipe(z.tuple([z.string(), z.string(), z.string()]));
const TOKEN_INHALT = z.object({ sid: NICHTLEERER_TEXT });

interface Zugang {
  auth: { workosApiBase: string; oidcClientId: string; oidcClientSecret: string };
}

interface Profil {
  sub: string;
  email?: string | null | undefined;
  email_verified?: unknown;
  firstName?: string | null | undefined;
  lastName?: string | null | undefined;
  locale?: string | null | undefined;
}

interface Claims {
  sub: string;
  email: string | null;
  firstName?: string;
  lastName?: string;
  sprache?: string;
}

interface Oidc {
  authorizeUrl: (angaben: { challenge: string; state: string; redirectUri: string }) => Promise<string>;
  exchange: (angaben: { code: string; verifier: string }) => Promise<{ claims: Claims; workosSessionId: string | null }>;
  sessionLogoutUrl: (angaben: { workosSessionId: string; returnTo?: string | undefined }) => string;
}

export function makePkce(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(PKCE_VERIFIER_BYTES).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function claimsFromPayload(payload: Profil): Claims {
  const email = payload.email_verified === true ? (payload.email ?? null) : null;
  return {
    sub: payload.sub,
    email,
    ...(payload.firstName && { firstName: payload.firstName }),
    ...(payload.lastName && { lastName: payload.lastName }),
    ...(payload.locale && { sprache: payload.locale }),
  };
}

function sidFromAccessToken(accessToken: unknown): string | null {
  const teile = ZUGRIFFSTOKEN.safeParse(accessToken);
  if (!teile.success) return null;
  try {
    const inhalt = Buffer.from(teile.data[1], "base64url").toString("utf8");
    return TOKEN_INHALT.safeParse(JSON.parse(inhalt)).data?.sid ?? null;
  } catch {
    return null;
  }
}

export function makeOidc(config: Zugang, { _fetch = anfrage }: { _fetch?: typeof anfrage } = {}): Oidc {
  const authorizeEndpoint = `${config.auth.workosApiBase}/user_management/authorize`;
  const authenticateEndpoint = `${config.auth.workosApiBase}/user_management/authenticate`;

  return {
    authorizeUrl({ challenge, state, redirectUri }) {
      const params = new URLSearchParams({
        response_type: "code",
        client_id: config.auth.oidcClientId,
        redirect_uri: redirectUri,
        provider: "authkit",
        code_challenge: challenge,
        code_challenge_method: "S256",
        state,
      });
      return Promise.resolve(`${authorizeEndpoint}?${params.toString()}`);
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
      if (!response.ok) throw new Error(`authenticate HTTP ${String(response.status)}`);
      const antwort = ANTWORT.safeParse(await response.json());
      if (!antwort.success) throw new Error("authenticate: user fehlt in der Antwort");
      const nutzer = NUTZER.safeParse(antwort.data.user);
      if (!nutzer.success) throw new Error("authenticate: user.id fehlt in der Antwort");
      const user = nutzer.data;
      return {
        claims: claimsFromPayload({
          sub: user.id,
          email: user.email,
          email_verified: user.email_verified,
          firstName: user.first_name,
          lastName: user.last_name,
          locale: user.locale,
        }),
        workosSessionId: sidFromAccessToken(antwort.data.access_token),
      };
    },

    sessionLogoutUrl({ workosSessionId, returnTo }) {
      const params = new URLSearchParams({ session_id: workosSessionId });
      if (returnTo) params.set("return_to", returnTo);
      return `${config.auth.workosApiBase}/user_management/sessions/logout?${params.toString()}`;
    },
  };
}
