import { Router } from "express";
import { z } from "zod";
import { pruefeKoerper } from "../utils/eingabe-pruefen.ts";
import { validIdentity, IDENTITY_MAX_LEN } from "./_validation.ts";
import { checkSubAlreadyMerged } from "../onboard-guard.js";
import { geoLookupAdapter } from "../geo/registry.ts";
import { resolveOnboardCountry, tenantGeoForCountry } from "../geo/resolve.ts";
import { PROVIDER, SKIP_VERMERK_SCHLUESSEL, shouldPersistProvisionResult } from "../begriffe/nummern-vergabe.ts";
import { KYC_OUTBOUND_MIN, tenantIdForSubject } from "../begriffe/mandant.ts";
import { provisionReason } from "../billing/provision-outcome.ts";
import { kauflandFuer } from "../begriffe/rufnummern.ts";
import {
  registerTenant,
  setTenantGeo,
  normalizePrivateNumber,
  requestNumber,
} from "../store/state-ops.js";
import { speicherBereiche } from "../store.js";
import { operatorRoutes } from "../wiring/operator-routes.ts";
import { fehler } from "../utils/ergebnis.ts";
import {
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_FORBIDDEN,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_TOO_MANY_REQUESTS,
  antworteFehler,
  lehneEingabeAb,
} from "../utils/http.ts";

const ONBOARD_REASON_STATUS = {
  tenant_inactive: HTTP_FORBIDDEN,
  tenant_cap: HTTP_CONFLICT,
  global_cap: HTTP_TOO_MANY_REQUESTS,
};

const RETRY_REASON_STATUS = {
  already_provisioned: HTTP_CONFLICT,
  tenant_cap: HTTP_CONFLICT,
  global_cap: HTTP_TOO_MANY_REQUESTS,
  needs_manual_reconcile: HTTP_CONFLICT,
  persist_error: HTTP_SERVICE_UNAVAILABLE,
};
const RETRY_REASON_MESSAGE = {
  needs_manual_reconcile:
    "Haengender Nummernkauf ausserhalb des sicheren Nachfuehr-Fensters - " +
    "bitte Provider-/Stripe-Zustand manuell abgleichen (Runbook PROV-01), kein Auto-Retry.",
};

function requireValidTenantId(res, tenantId) {
  return !lehneEingabeAb(
    res,
    !validIdentity(tenantId),
    `tenantId ist Pflicht (nicht leer, ohne Whitespace, <=${IDENTITY_MAX_LEN} Zeichen)`,
  );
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
  if (
    lehneEingabeAb(
      res,
      idpSubject !== undefined && !validIdentity(idpSubject),
      `idpSubject ungueltig (nicht leer, ohne Whitespace, <=${IDENTITY_MAX_LEN} Zeichen)`,
    )
  ) {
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
  return fehler("persist_error");
}

async function nummerZuruecknehmen(store, { tenantId, id }) {
  await speicherBereiche(store).nummernkauf.entferneNummer({ tenantId, numberId: id });
  const zustand = store.load();
  zustand.numbers = zustand.numbers.filter((nummer) => nummer.id !== id);
}

async function nummerUndDeckeSichern(store, tenantId, angefragt) {
  const nummerGeschrieben = Promise.resolve(
    store.nummernSichern?.(tenantId, { neuanlageZuruecknehmen: true }),
  );
  const deckeGeschrieben = Promise.resolve(store.budgetVorbelegen?.(tenantId)).catch(persistFehler);
  await nummerGeschrieben;
  const deckenfehler = await deckeGeschrieben;
  if (deckenfehler && angefragt) await nummerZuruecknehmen(store, angefragt);
  return deckenfehler;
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
  if (!jobRes.ok) return antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "Persistenz fehlgeschlagen");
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

    const onboardGuardHit = checkSubAlreadyMerged({
      sub,
      tenantId,
      resolveTenant: store.resolveTenant,
    });
    if (onboardGuardHit) {
      audit("onboard_denied", req, `tenant=${tenantId} grund=sub_already_merged`);
      return antworteFehler(res, onboardGuardHit.status, onboardGuardHit.error);
    }

    const { country, geo, numberCountry } = onboardStandort({ config, geoLookup }, req, koerper.country);

    try {
      normalizePrivateNumber(privateNumber, country);
    } catch {
      return antworteFehler(
        res,
        HTTP_BAD_REQUEST,
        "privateNumber ungueltig (E.164 erwartet, erlaubtes Land)",
      );
    }

    let gesichert;
    const numberResult = await store
      .withStoreLock(() => {
        const s = store.load();
        registerTenant(s, tenantId, {
          firstName,
          lastName,
          privateNumber,
          idpSubject: sub,
          defaultBudgetCents: config.billing.defaultTenantBudgetCents,
          country,
        });
        setTenantGeo(s, tenantId, geo);
        const r = requestNumber(s, {
          tenantId,
          provider: PROVIDER.TELNYX,
          country: numberCountry,
          maxNumbers: config.provisioning.maxNumbers,
          maxNumbersPerTenant: config.provisioning.maxNumbersPerTenant,
        });
        if (shouldPersistProvisionResult({ ok: r.ok, reason: r.fehler })) {
          store.save();
          gesichert = nummerUndDeckeSichern(store, tenantId, r.wert?.number);
          store.stammdatenSchreiben?.(tenantId, [...(sub ? ["idpSubject"] : []), ...SKIP_VERMERK_SCHLUESSEL]);
        }
        return r;
      })
      .catch(persistFehler);
    const schreibfehler = await Promise.resolve(gesichert).catch(persistFehler);
    if (schreibfehler || (!numberResult.ok && numberResult.fehler === "persist_error"))
      return antworteFehler(res, HTTP_SERVICE_UNAVAILABLE, "Persistenz fehlgeschlagen");
    if (!numberResult.ok) {
      audit("onboard_denied", req, `tenant=${tenantId} grund=${numberResult.fehler}`);
      return res
        .status(ONBOARD_REASON_STATUS[numberResult.fehler] || HTTP_BAD_REQUEST)
        .json({ error: `Nummer-Anfrage abgelehnt (${numberResult.fehler})` });
    }
    const angebot = { tenantId, number: numberResult.wert.number, country };
    return nummerBereitstellen({ config, audit, provisioning }, { req, res }, angebot);
  });

  operator.post("/api/onboard/retry", async (req, res) => {
    const { tenantId } = pruefeKoerper(res, { schema: RETRY_KOERPER }, req.body);
    if (!requireValidTenantId(res, tenantId)) return;
    if (!store.tenantActiveSubscriber(tenantId, KYC_OUTBOUND_MIN)) {
      audit("onboard_retry_denied", req, `tenant=${tenantId} grund=kein_aktiver_subscriber`);
      return antworteFehler(
        res,
        HTTP_FORBIDDEN,
        "Kein aktiver, verifizierter Subscriber - kein Nummernkauf.",
      );
    }
    const result = await provisioning.triggerTenantProvisioning(tenantId);
    const grund = provisionReason(result);
    audit("onboard_retry", req, `tenant=${tenantId} ok=${result.ok} grund=${grund}`);
    if (!result.ok)
      return res
        .status(RETRY_REASON_STATUS[grund] || HTTP_BAD_REQUEST)
        .json({
          error: RETRY_REASON_MESSAGE[grund] || `Re-Provisioning abgelehnt (${grund})`,
        });
    res.json({ tenantId, numberId: result.wert.numberId, reason: grund, jobId: result.wert.jobId });
  });

  return router;
}
