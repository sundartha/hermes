import { Router } from "express";
import { z } from "zod";
import { speicherBereiche } from "../../store/eingang.js";
import {
  pruefeKoerper,
  fehler,
  ok,
  operatorRoutes,
  HTTP_FORBIDDEN,
  HTTP_SERVICE_UNAVAILABLE,
  antworteFehler,
  lehneEingabeAb,
  jetztMs,
} from "../../utils/eingang.ts";
import { validIdentity } from "../../routes/_validation.ts";
import { onboardAblehnung, wiederholungAblehnung } from "../onboard-ablehnung.ts";
import { checkSubAlreadyMerged } from "../onboard-guard.js";
import { geoLookupAdapter } from "../geo/registry.ts";
import { resolveOnboardCountry, tenantGeoForCountry } from "../geo/resolve.ts";
import {
  PROVIDER,
  REQUEST_NUMBER_REASON,
  kaufSchluessel,
  KYC_OUTBOUND_MIN,
  tenantIdForSubject,
  kauflandFuer,
} from "../../begriffe/eingang.ts";
import { provisionReason } from "../../billing/eingang.ts";
import { kaufNummer } from "../../store/eingang.js";

const ABLEHNUNG_JE_GRUND = {
  inaktiv: REQUEST_NUMBER_REASON.TENANT_INACTIVE,
  mandant: REQUEST_NUMBER_REASON.TENANT_CAP,
};

function requireValidTenantId(res, tenantId) {
  return !lehneEingabeAb(res, !validIdentity(tenantId), "invalid_tenant_id");
}

const ONBOARD_KOERPER = z
  .object({
    tenantId: z.unknown(),
    idpSubject: z.unknown(),
    country: z.unknown(),
    firstName: z.unknown(),
    lastName: z.unknown(),
  })
  .catch({});
const RETRY_KOERPER = z.object({ tenantId: z.unknown() }).catch({});

function onboardIdentitaet(koerper, res) {
  const { tenantId: bodyTenantId, idpSubject } = koerper;
  if (lehneEingabeAb(res, idpSubject !== undefined && !validIdentity(idpSubject), "invalid_idp_subject")) {
    return null;
  }
  const sub = idpSubject ?? null;
  const tenantId = sub ? tenantIdForSubject(sub) : bodyTenantId;
  if (!requireValidTenantId(res, tenantId)) return null;
  return { sub, tenantId };
}

function onboardStandort({ config, geoLookup }, req, userCountry) {
  const proposedCountry = config.provisioning.geoEnabled ? geoLookup(req.ip)?.country : null;
  const country = resolveOnboardCountry({
    userCountry,
    proposedCountry,
    fallbackCountry: config.provisioning.provisioningCountry,
  });
  const geo = tenantGeoForCountry(country);
  const numberCountry = kauflandFuer(country);
  return { country, geo, numberCountry };
}

function persistFehler(ursache) {
  console.error("[onboard] Persistenz fehlgeschlagen:", ursache.message);
}

async function meldeKundenAn({ store, config }, tenantId, { idpSubject, numberCountry, ergaenzung }) {
  const { maxNumbersPerTenant, provisioningEnabled } = config.provisioning;
  const number = kaufNummer({ tenantId, provider: PROVIDER.TELNYX, country: numberCountry });
  const gebucht = await speicherBereiche(store).nummernkauf.meldeKundenAn({
    tenantId,
    idpSubject,
    number,
    hoechstens: maxNumbersPerTenant,
    ergaenzung,
    auftrag: provisioningEnabled
      ? { idempotencyKey: kaufSchluessel(number.id), jetztIso: new Date(jetztMs()).toISOString() }
      : null,
  });
  return gebucht.ok ? ok({ number }) : fehler(ABLEHNUNG_JE_GRUND[gebucht.grund]);
}

async function nummerBereitstellen({ config, audit, provisioning }, { req, res }, angebot) {
  const { tenantId, number, country } = angebot;
  const numberId = number.id;
  audit("onboard_request", req, `tenant=${tenantId} number=${numberId}`);

  if (!config.provisioning.provisioningEnabled)
    return res.json({
      tenantId,
      numberId,
      status: number.status,
      country,
      provisioning: "disabled",
    });

  const jobRes = await provisioning.queueProvisioning(numberId, tenantId);
  if (!jobRes.ok) return antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "persistence_failed");
  const { jobId } = jobRes.wert;
  audit("onboard_queued", req, `tenant=${tenantId} number=${numberId} job=${jobId}`);
  res.json({
    tenantId,
    numberId,
    status: number.status,
    country,
    provisioning: "queued",
    jobId,
  });

  void provisioning.runProvisioningDrainExclusive();
}

export function makeOnboardRoutes({ store, config, audit, provisioning, operatorAuth }) {
  const router = Router();
  const operator = operatorRoutes({ router, operatorAuth });

  const geoLookup = geoLookupAdapter();

  operator.post("/api/onboard", async (req, res) => {
    const koerper = pruefeKoerper(res, { schema: ONBOARD_KOERPER }, req.body);
    const identitaet = onboardIdentitaet(koerper, res);
    if (!identitaet) return;
    const { sub, tenantId } = identitaet;
    const { firstName, lastName } = koerper;

    let onboardGuardHit;
    try {
      onboardGuardHit = await checkSubAlreadyMerged({
        sub,
        tenantId,
        mandantZuAnmeldung: store.mandantZuAnmeldung,
      });
    } catch (ursache) {
      persistFehler(ursache);
      return antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "persistence_failed");
    }
    if (onboardGuardHit) {
      audit("onboard_denied", req, `tenant=${tenantId} grund=sub_already_merged`);
      return antworteFehler(res, onboardGuardHit.status, onboardGuardHit.error);
    }

    const { country, geo, numberCountry } = onboardStandort({ config, geoLookup }, req, koerper.country);

    const ergaenzung = { firstName, lastName, ...geo };
    const anmeldung = { idpSubject: sub, numberCountry, ergaenzung };
    const gebucht = await meldeKundenAn({ store, config }, tenantId, anmeldung).catch(persistFehler);
    if (!gebucht) return antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "persistence_failed");
    if (!gebucht.ok) {
      audit("onboard_denied", req, `tenant=${tenantId} grund=${gebucht.fehler}`);
      const { status, error } = onboardAblehnung(gebucht.fehler);
      return antworteFehler(res, status, error);
    }
    const angebot = { tenantId, number: gebucht.wert.number, country };
    return nummerBereitstellen({ config, audit, provisioning }, { req, res }, angebot);
  });

  operator.post("/api/onboard/retry", async (req, res) => {
    const { tenantId } = pruefeKoerper(res, { schema: RETRY_KOERPER }, req.body);
    if (!requireValidTenantId(res, tenantId)) return;
    let aktiv;
    try {
      aktiv = await store.tenantActiveSubscriber(tenantId, KYC_OUTBOUND_MIN);
    } catch (ursache) {
      persistFehler(ursache);
      return antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "persist_error");
    }
    if (!aktiv) {
      audit("onboard_retry_denied", req, `tenant=${tenantId} grund=kein_aktiver_subscriber`);
      return antworteFehler(res, HTTP_FORBIDDEN, "no_verified_subscriber");
    }
    const result = await provisioning.triggerTenantProvisioning(tenantId);
    const grund = provisionReason(result);
    audit("onboard_retry", req, `tenant=${tenantId} ok=${result.ok} grund=${grund}`);
    if (!result.ok) {
      const { status, error } = wiederholungAblehnung(grund);
      return antworteFehler(res, status, error);
    }
    res.json({ tenantId, numberId: result.wert.numberId, reason: grund, jobId: result.wert.jobId });
  });

  return router;
}
