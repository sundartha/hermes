import { Router } from "express";
import { z } from "zod";
import { speicherBereiche } from "../../store.js";
import { pruefeKoerper } from "../../utils/eingabe-pruefen.ts";
import { validIdentity } from "../../routes/_validation.ts";
import { checkSubAlreadyMerged } from "../onboard-guard.js";
import { geoLookupAdapter } from "../geo/registry.ts";
import { resolveOnboardCountry, tenantGeoForCountry } from "../geo/resolve.ts";
import { GLOBAL_CAP_REASON, PROVIDER, REQUEST_NUMBER_REASON, kaufSchluessel } from "../../begriffe/nummern-vergabe.ts";
import { fehler, ok } from "../../utils/ergebnis.ts";
import { KYC_OUTBOUND_MIN, tenantIdForSubject } from "../../begriffe/mandant.ts";
import { provisionReason } from "../../billing/eingang.ts";
import { kauflandFuer } from "../../begriffe/rufnummern.ts";
import { kaufNummer, normalizePrivateNumber } from "../../store.js";
import { operatorRoutes } from "../../utils/betreiber-routen.ts";
import {
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_FORBIDDEN,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_TOO_MANY_REQUESTS,
  antworteFehler,
  lehneEingabeAb,
} from "../../utils/http.ts";
import { jetztMs } from "../../utils/zeitquelle.ts";

const ONBOARD_REASON_STATUS = {
  tenant_inactive: HTTP_FORBIDDEN,
  tenant_cap: HTTP_CONFLICT,
  global_cap: HTTP_TOO_MANY_REQUESTS,
};

const ABLEHNUNG_JE_GRUND = {
  inaktiv: REQUEST_NUMBER_REASON.TENANT_INACTIVE,
  plattform: GLOBAL_CAP_REASON,
  mandant: REQUEST_NUMBER_REASON.TENANT_CAP,
};

const RETRY_REASON_STATUS = {
  already_provisioned: HTTP_CONFLICT,
  tenant_cap: HTTP_CONFLICT,
  global_cap: HTTP_TOO_MANY_REQUESTS,
  persist_error: HTTP_SERVICE_UNAVAILABLE,
};
const KENNUNG_ZEICHEN = "abcdefghijklmnopqrstuvwxyz0123456789_";

function istKennung(wert) {
  return typeof wert === "string" && wert !== "" && [...wert].every((zeichen) => KENNUNG_ZEICHEN.includes(zeichen));
}

function kennungOderErsatz(grund, ersatz) {
  return istKennung(grund) ? grund : ersatz;
}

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
    privateNumber: z.unknown(),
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
  const { maxNumbers, maxNumbersPerTenant, provisioningEnabled } = config.provisioning;
  const number = kaufNummer({ tenantId, provider: PROVIDER.TELNYX, country: numberCountry });
  const gebucht = await speicherBereiche(store).nummernkauf.meldeKundenAn({
    tenantId,
    idpSubject,
    number,
    hoechstens: maxNumbersPerTenant,
    plattformHoechstens: maxNumbers,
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
    const { firstName, lastName, privateNumber } = koerper;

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

    let eigeneNummer;
    try {
      eigeneNummer = normalizePrivateNumber(privateNumber, country);
    } catch {
      return antworteFehler(res, HTTP_BAD_REQUEST, "invalid_private_number");
    }

    const ergaenzung = { firstName, lastName, privateNumber: eigeneNummer, ...geo };
    const anmeldung = { idpSubject: sub, numberCountry, ergaenzung };
    const gebucht = await meldeKundenAn({ store, config }, tenantId, anmeldung).catch(persistFehler);
    if (!gebucht) return antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "persistence_failed");
    if (!gebucht.ok) {
      audit("onboard_denied", req, `tenant=${tenantId} grund=${gebucht.fehler}`);
      return res
        .status(ONBOARD_REASON_STATUS[gebucht.fehler] || HTTP_BAD_REQUEST)
        .json({ error: kennungOderErsatz(gebucht.fehler, "onboard_rejected") });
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
    if (!result.ok)
      return res
        .status(RETRY_REASON_STATUS[grund] || HTTP_BAD_REQUEST)
        .json({ error: kennungOderErsatz(grund, "retry_rejected") });
    res.json({ tenantId, numberId: result.wert.numberId, reason: grund, jobId: result.wert.jobId });
  });

  return router;
}
