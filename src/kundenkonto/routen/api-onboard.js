import { Router } from "express";
import { z } from "zod";
import {
  fehler,
  fehlerText,
  ok,
  operatorRoutes,
  pruefeKoerper,
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_FORBIDDEN,
  HTTP_SERVICE_UNAVAILABLE,
  antworteFehler,
  jetztMs,
} from "../../utils/eingang.ts";
import { validIdentity } from "../../routes/_validation.ts";
import { checkSubAlreadyMerged } from "../onboard-guard.ts";
import { geoLookupAdapter } from "../geo/registry.ts";
import { resolveOnboardCountry, tenantGeoForCountry } from "../geo/resolve.ts";
import {
  REQUEST_NUMBER_REASON,
  KYC_OUTBOUND_MIN,
  tenantIdForSubject,
  kauflandFuer,
} from "../../begriffe/eingang.ts";
import { provisionReason } from "../../billing/eingang.ts";

const ABLEHNUNG_DER_ANMELDUNG = {
  inaktiv: { status: HTTP_FORBIDDEN, error: REQUEST_NUMBER_REASON.TENANT_INACTIVE },
  mandant: { status: HTTP_CONFLICT, error: REQUEST_NUMBER_REASON.TENANT_CAP },
};

const RETRY_REASON_STATUS = {
  already_provisioned: HTTP_CONFLICT,
  tenant_cap: HTTP_CONFLICT,
  persist_error: HTTP_SERVICE_UNAVAILABLE,
};
const KENNUNG_ZEICHEN = "abcdefghijklmnopqrstuvwxyz0123456789_";

function kennungOderErsatz(grund, ersatz) {
  return grund && Array.from(grund).every((zeichen) => KENNUNG_ZEICHEN.includes(zeichen)) ? grund : ersatz;
}

const KENNUNG = z.string().refine(validIdentity);
const ONBOARD_KOERPER = z
  .object({
    tenantId: z.unknown(),
    idpSubject: z.unknown(),
    country: z.unknown(),
    firstName: z.unknown(),
    lastName: z.unknown(),
  })
  .partial()
  .catch({});
const RETRY_KOERPER = z.object({ tenantId: KENNUNG });

function onboardIdentitaet({ tenantId: bodyTenantId, idpSubject }, res) {
  const sub = KENNUNG.optional().safeParse(idpSubject);
  if (!sub.success) {
    antworteFehler(res, HTTP_BAD_REQUEST, "invalid_idp_subject");
    return null;
  }
  const tenantId = KENNUNG.safeParse(sub.data === undefined ? bodyTenantId : tenantIdForSubject(sub.data));
  if (!tenantId.success) {
    antworteFehler(res, HTTP_BAD_REQUEST, "invalid_tenant_id");
    return null;
  }
  return { sub: sub.data ?? null, tenantId: tenantId.data };
}

function meldePersistenzfehler(res, ursache, kennung) {
  console.error("[onboard] Persistenz fehlgeschlagen:", fehlerText(ursache));
  antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, kennung);
}

const geoLookup = geoLookupAdapter();

function onboardLand({ geoEnabled, provisioningCountry }, userCountry) {
  const proposedCountry = geoEnabled ? geoLookup()?.country : null;
  return resolveOnboardCountry({ userCountry, proposedCountry, fallbackCountry: provisioningCountry });
}

async function nummerBereitstellen(
  { config, audit, provisioning },
  { req, res },
  { tenantId, number, country },
) {
  const numberId = number.id;
  audit("onboard_request", req, `tenant=${tenantId} number=${numberId}`);
  const antwort = { tenantId, numberId, status: number.status, country };

  if (!config.provisioning.provisioningEnabled) {
    res.json({ ...antwort, provisioning: "disabled" });
    return;
  }

  const auftrag = await provisioning.queueProvisioning(numberId, tenantId);
  if (!auftrag.ok) {
    antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "persistence_failed");
    return;
  }
  const { jobId } = auftrag.wert;
  audit("onboard_queued", req, `tenant=${tenantId} number=${numberId} job=${jobId}`);
  res.json({ ...antwort, provisioning: "queued", jobId });

  provisioning.runProvisioningDrainExclusive().catch((ursache) => {
    console.error("[onboard] Nummernkauf-Lauf fehlgeschlagen:", fehlerText(ursache));
  });
}

async function bucheAnmeldung({ store, mandantZuAnmeldung, config }, { sub, tenantId }, koerper) {
  const zugeordnet = await checkSubAlreadyMerged({ sub, tenantId, mandantZuAnmeldung });
  if (zugeordnet) return fehler(zugeordnet);

  const { maxNumbersPerTenant, provisioningEnabled } = config.provisioning;
  const country = onboardLand(config.provisioning, koerper.country);
  const gebucht = await store.meldeKundenAn({
    tenantId,
    idpSubject: sub,
    country: kauflandFuer(country),
    hoechstens: maxNumbersPerTenant,
    ergaenzung: { firstName: koerper.firstName, lastName: koerper.lastName, ...tenantGeoForCountry(country) },
    auftragUm: provisioningEnabled ? new Date(jetztMs()).toISOString() : null,
  });
  if (!gebucht.ok) return fehler(ABLEHNUNG_DER_ANMELDUNG[gebucht.fehler]);
  return ok({ tenantId, number: gebucht.wert.number, country });
}

async function meldeAn(dienste, { req, res }) {
  const koerper = ONBOARD_KOERPER.parse(req.body);
  const identitaet = onboardIdentitaet(koerper, res);
  if (!identitaet) return;

  let anmeldung;
  try {
    anmeldung = await bucheAnmeldung(dienste, identitaet, koerper);
  } catch (ursache) {
    meldePersistenzfehler(res, ursache, "persistence_failed");
    return;
  }
  if (!anmeldung.ok) {
    const { status, error } = anmeldung.fehler;
    dienste.audit("onboard_denied", req, `tenant=${identitaet.tenantId} grund=${error}`);
    antworteFehler(res, status, error);
    return;
  }
  await nummerBereitstellen(dienste, { req, res }, anmeldung.wert);
}

async function stosseErneutAn({ store, audit, provisioning }, { req, res }) {
  const koerper = pruefeKoerper(res, { schema: RETRY_KOERPER, meldung: "invalid_tenant_id" }, req.body);
  if (!koerper) return;
  const { tenantId } = koerper;
  let aktiv;
  try {
    aktiv = await store.tenantActiveSubscriber(tenantId, KYC_OUTBOUND_MIN);
  } catch (ursache) {
    meldePersistenzfehler(res, ursache, "persist_error");
    return;
  }
  if (!aktiv) {
    audit("onboard_retry_denied", req, `tenant=${tenantId} grund=kein_aktiver_subscriber`);
    antworteFehler(res, HTTP_FORBIDDEN, "no_verified_subscriber");
    return;
  }
  const ergebnis = await provisioning.triggerTenantProvisioning(tenantId);
  const grund = provisionReason(ergebnis);
  audit("onboard_retry", req, `tenant=${tenantId} ok=${String(ergebnis.ok)} grund=${String(grund)}`);
  if (!ergebnis.ok) {
    const error = kennungOderErsatz(grund, "retry_rejected");
    antworteFehler(res, RETRY_REASON_STATUS[error] ?? HTTP_BAD_REQUEST, error);
    return;
  }
  res.json({ tenantId, numberId: ergebnis.wert.numberId, reason: grund, jobId: ergebnis.wert.jobId });
}

export function makeOnboardRoutes(dienste) {
  const router = Router();
  const operator = operatorRoutes({ router, operatorAuth: dienste.operatorAuth });
  operator.post("/api/onboard", (req, res) => meldeAn(dienste, { req, res }));
  operator.post("/api/onboard/retry", (req, res) => stosseErneutAn(dienste, { req, res }));
  return router;
}
