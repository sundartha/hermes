import type { NextFunction, Request, Response } from "express";

import { BOOTSTRAP_TENANT_ID } from "../begriffe/eingang.ts";
import {
  HTTP_FORBIDDEN,
  HTTP_SERVICE_UNAVAILABLE,
  antworteFehler,
  fehlerText,
  isTrustedLocalCaller,
} from "../utils/eingang.ts";
import type { MandantZuAnmeldung } from "./mandant-zu-anmeldung.ts";

export { isTrustedLocalCaller };

type Anfragekopf = Pick<Request, "socket" | "headers">;

interface Anfrage extends Anfragekopf {
  auth?: { sub?: string | undefined } | undefined;
  tenant?: { tenantId?: string | null } | null | undefined;
}

interface Zuordnung {
  mandantZuAnmeldung: MandantZuAnmeldung;
}

interface Mandantenzuordnung {
  requestTenant: (req: Anfrage) => string;
  requireTenant: (req: Anfrage, res: Response) => string | null;
  mandantAufloesen: (req: Anfrage, res: Response, next: NextFunction) => Promise<void>;
}

const trustedLocalHeader = (req: Anfragekopf, name: string): string | null => {
  if (!isTrustedLocalCaller(req)) return null;
  const value = req.headers[name];
  return typeof value === "string" && value ? value : null;
};

export const internalIdentity = (req: Anfragekopf): string | null => trustedLocalHeader(req, "x-internal-identity");

export const internalTenant = (req: Anfragekopf): string | null => trustedLocalHeader(req, "x-internal-tenant");

export const OWNER_ID = "owner";
export const ANON_IDENTITY = "anon";

export const TENANT_REJECT = "reject";

export const operatorChannelTenant = (req: Anfragekopf): string =>
  isTrustedLocalCaller(req) ? BOOTSTRAP_TENANT_ID : TENANT_REJECT;

export const tenantOwnsCall = (call: { tenantId?: string | null | undefined }, tenant: string | undefined): boolean => call.tenantId === tenant;

const aufgeloest = new WeakMap<Anfrage, string | null>();

const mandantOderAblehnung = (tenantId: string | null | undefined): string => {
  if (!tenantId) return TENANT_REJECT;
  return tenantId;
};

const anmeldungVon = (req: Anfrage): string | null => {
  if (!req.auth) return internalIdentity(req);
  const { sub } = req.auth;
  if (!sub) return null;
  return sub;
};

export function makeRequestTenant({ mandantZuAnmeldung }: Zuordnung): Mandantenzuordnung {
  async function mandantAufloesen(req: Anfrage, res: Response, next: NextFunction): Promise<void> {
    const anmeldung = req.tenant || internalTenant(req) ? null : anmeldungVon(req);
    if (!anmeldung) {
      next();
      return;
    }
    try {
      aufgeloest.set(req, await mandantZuAnmeldung(anmeldung, { geprueft: Boolean(req.auth?.sub) }));
    } catch (fehler) {
      console.error("[mandant] Anmeldung nicht aufgeloest:", fehlerText(fehler));
      antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "tenant_lookup_failed");
      return;
    }
    next();
  }

  function requestTenant(req: Anfrage): string {
    if (req.tenant) return mandantOderAblehnung(req.tenant.tenantId);
    const forwarded = internalTenant(req);
    if (forwarded) return forwarded;
    if (!anmeldungVon(req)) return req.auth ? TENANT_REJECT : operatorChannelTenant(req);
    return mandantOderAblehnung(aufgeloest.get(req));
  }

  function requireTenant(req: Anfrage, res: Response): string | null {
    const tenant = requestTenant(req);
    if (tenant === TENANT_REJECT) {
      antworteFehler(res, HTTP_FORBIDDEN, "no_tenant_linked");
      return null;
    }
    return tenant;
  }

  return { requestTenant, requireTenant, mandantAufloesen };
}
