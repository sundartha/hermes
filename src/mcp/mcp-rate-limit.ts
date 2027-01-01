import type { Request } from "express";
import {
  makeFixedWindowCounter,
  RATE_WINDOW_MS,
  RATE_SWEEP_INTERVAL_MS,
  isTrustedLocalCaller,
} from "../utils/eingang.ts";
import { TENANT_REJECT } from "../kundenkonto/eingang.ts";

type Absender = Pick<Request, "ip">;
type Anfrage = Pick<Request, "ip" | "socket" | "headers">;

interface Angemeldet {
  auth?: { sub?: string | undefined } | undefined;
}

type Treffer = ReturnType<ReturnType<typeof makeFixedWindowCounter>>;

export interface McpDrosseln {
  ablehnung: (req: Anfrage, angaben: { verifizierteSub: string | null }) => Treffer;
  mandant: (req: Anfrage & Angemeldet, angaben: { scopedTenant: string }) => Treffer;
  ipSperre: (req: Anfrage) => Treffer;
}

export function ablehnungsSchluessel(req: Absender, verifizierteSub: string | null): string {
  if (typeof verifizierteSub === "string" && verifizierteSub) return `sub:${verifizierteSub}`;
  return `ip:${String(req.ip)}`;
}

export function mandantSchluessel(req: Absender & Angemeldet, scopedTenant: string): string {
  if (!req.auth) return `ip:${String(req.ip)}`;
  if (scopedTenant === TENANT_REJECT) return req.auth.sub ? `sub:${req.auth.sub}` : `ip:${String(req.ip)}`;
  return `tenant:${scopedTenant}`;
}

const TRUSTED_LOCAL_RESULT = Object.freeze({ allowed: true, retryAfterS: 0 });

export function makeMcpDrosseln({ limitPerMin }: { limitPerMin: number }): McpDrosseln {
  const ablehnungHit = makeFixedWindowCounter({
    windowMs: RATE_WINDOW_MS,
    limit: limitPerMin,
    sweepMs: RATE_SWEEP_INTERVAL_MS,
  });
  const mandantHit = makeFixedWindowCounter({
    windowMs: RATE_WINDOW_MS,
    limit: limitPerMin,
    sweepMs: RATE_SWEEP_INTERVAL_MS,
  });

  function ablehnung(req: Anfrage, { verifizierteSub }: { verifizierteSub: string | null }): Treffer {
    if (isTrustedLocalCaller(req)) return TRUSTED_LOCAL_RESULT;
    return ablehnungHit(ablehnungsSchluessel(req, verifizierteSub));
  }

  function mandant(req: Anfrage & Angemeldet, { scopedTenant }: { scopedTenant: string }): Treffer {
    if (isTrustedLocalCaller(req)) return TRUSTED_LOCAL_RESULT;
    return mandantHit(mandantSchluessel(req, scopedTenant));
  }

  function ipSperre(req: Anfrage): Treffer {
    if (isTrustedLocalCaller(req)) return TRUSTED_LOCAL_RESULT;
    return ablehnungHit.peek(ablehnungsSchluessel(req, null));
  }

  return { ablehnung, mandant, ipSperre };
}
