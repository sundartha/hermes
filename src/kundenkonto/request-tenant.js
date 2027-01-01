import { BOOTSTRAP_TENANT_ID } from "../begriffe/eingang.ts";
import {
  HTTP_FORBIDDEN,
  HTTP_SERVICE_UNAVAILABLE,
  antworteFehler,
  fehlerText,
  isTrustedLocalCaller,
} from "../utils/eingang.ts";

export { isTrustedLocalCaller };

const trustedLocalHeader = (req, name) => {
  if (!isTrustedLocalCaller(req)) return null;
  const value = req.headers[name];
  return typeof value === "string" && value ? value : null;
};

export const internalIdentity = (req) => trustedLocalHeader(req, "x-internal-identity");

export const internalTenant = (req) => trustedLocalHeader(req, "x-internal-tenant");

export const OWNER_ID = "owner";
export const ANON_IDENTITY = "anon";

export const TENANT_REJECT = "reject";

export const operatorChannelTenant = (req) =>
  isTrustedLocalCaller(req) ? BOOTSTRAP_TENANT_ID : TENANT_REJECT;

export const tenantOwnsCall = (call, tenant) => call.tenantId === tenant;

const aufgeloest = new WeakMap();

const mandantOderAblehnung = (tenantId) => {
  if (!tenantId) return TENANT_REJECT;
  return tenantId;
};

const anmeldungVon = (req) => {
  if (!req.auth) return internalIdentity(req);
  const { sub } = req.auth;
  if (!sub) return null;
  return sub;
};

export function makeRequestTenant(store) {
  async function mandantAufloesen(req, res, next) {
    const anmeldung = req.tenant || internalTenant(req) ? null : anmeldungVon(req);
    if (!anmeldung) {
      next();
      return;
    }
    try {
      aufgeloest.set(req, await store.mandantZuAnmeldung(anmeldung, { geprueft: Boolean(req.auth?.sub) }));
    } catch (fehler) {
      console.error("[mandant] Anmeldung nicht aufgeloest:", fehlerText(fehler));
      antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "tenant_lookup_failed");
      return;
    }
    next();
  }

  function requestTenant(req) {
    if (req.tenant) return mandantOderAblehnung(req.tenant.tenantId);
    const forwarded = internalTenant(req);
    if (forwarded) return forwarded;
    if (!anmeldungVon(req)) return req.auth ? TENANT_REJECT : operatorChannelTenant(req);
    return mandantOderAblehnung(aufgeloest.get(req));
  }

  function requireTenant(req, res) {
    const tenant = requestTenant(req);
    if (tenant === TENANT_REJECT) {
      antworteFehler(res, HTTP_FORBIDDEN, "no_tenant_linked");
      return null;
    }
    return tenant;
  }

  return { requestTenant, requireTenant, mandantAufloesen };
}
