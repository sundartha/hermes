import { BOOTSTRAP_TENANT_ID } from "../begriffe/mandant.ts";
import { HTTP_FORBIDDEN, HTTP_SERVICE_UNAVAILABLE, antworteFehler } from "../utils/http.ts";
import { fehlerText } from "../utils/fehler-text.ts";
import { isLocalSocket, isTrustedLocalCaller } from "../utils/vertrauter-aufruf.ts";

export { isLocalSocket, isTrustedLocalCaller };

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

const anmeldungVon = (req) => {
  const sub = req.auth ? req.auth.sub : null;
  const internal = req.auth ? null : internalIdentity(req);
  return sub || internal || null;
};

export function makeTenantResolver({ store }) {
  async function mandantAufloesen(req, res, next) {
    if (req.tenant || internalTenant(req)) return next();
    const anmeldung = anmeldungVon(req);
    if (!anmeldung) return next();
    try {
      aufgeloest.set(req, (await store.mandantZuAnmeldung(anmeldung)) || null);
    } catch (fehler) {
      console.error("[mandant] Anmeldung nicht aufgeloest:", fehlerText(fehler));
      return res.status(HTTP_SERVICE_UNAVAILABLE).json({ error: "tenant_lookup_failed" });
    }
    return next();
  }

  function requestTenant(req) {
    if (req.tenant) return req.tenant.tenantId || TENANT_REJECT;
    const forwarded = internalTenant(req);
    if (forwarded) return forwarded;
    if (!anmeldungVon(req)) return req.auth ? TENANT_REJECT : operatorChannelTenant(req);
    return aufgeloest.get(req) || TENANT_REJECT;
  }

  function requireTenant(req, res) {
    const tenant = requestTenant(req);
    if (tenant === TENANT_REJECT) {
      antworteFehler(res, HTTP_FORBIDDEN, "no_tenant_linked");
      return null;
    }
    return tenant;
  }

  return {
    mandantAufloesen,
    isLocalSocket,
    internalIdentity,
    internalTenant,
    requestTenant,
    requireTenant,
    tenantOwnsCall,
    OWNER_ID,
    ANON_IDENTITY,
    TENANT_REJECT,
  };
}

export const createTenantResolver = makeTenantResolver;

export function makeRequestTenant(store) {
  const { requestTenant, requireTenant, mandantAufloesen } = makeTenantResolver({ store });
  return { requestTenant, requireTenant, mandantAufloesen };
}
