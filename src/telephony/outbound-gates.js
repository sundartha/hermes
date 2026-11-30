import { config as defaultConfig } from "../config.ts";
import { BOOTSTRAP_TENANT_ID, KYC_OUTBOUND_MIN } from "../begriffe/mandant.ts";
import {
  countryForE164,
  hatKaufbareVorwahl,
  hasTrunkZeroAfterCountryCode,
  homeCountryCode,
  normalizeDialTarget,
} from "../begriffe/rufnummern.ts";
import { eurText, spendMonthEndDate, outboundReserveCents } from "../begriffe/abrechnung.ts";
import { ownerSelfCallGranted } from "../callee-is-owner.ts";
import { emergencyBrakeSeconds } from "../call-duration.ts";
import { findActiveNumber } from "../store/views.ts";
import { sendeAusgabenwarnung } from "./ausgabenwarnung.ts";
import { E164 } from "../begriffe/anruf-pruefung.ts";
import { invalidText, validateAssistantContext, validateMandate } from "../i18n/anruf-eingabe-texte.ts";
import { findPlan } from "../plans.ts";
import { resolvePeriodStartIso } from "../billing/period.ts";
import { includedMinutesFor } from "../billing/plan-caps.ts";
import { deniedPrefix, isDenied } from "./number-denylist.ts";
import { localeFor } from "../i18n/locales.ts";
import { STARTSPRACHE } from "../konfiguration/standardsprache.ts";
import { anrufpauseGilt } from "../utils/anrufpause.ts";
import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_SERVICE_UNAVAILABLE, HTTP_TOO_MANY_REQUESTS } from "../utils/http.ts";
import { KEINE_DB_RESERVIERUNG, LEITUNGSPLATZ_ENTSCHEIDUNG, RESERVIERUNG_GRUND } from "../store.js";
import { fuehreToreAus } from "./gates-bestanden.ts";
import { MS_PER_HOUR, MS_PER_SECOND } from "../utils/timer.ts";
import { fehlerText } from "../utils/fehler-text.ts";

export const E164_FORMAT_ERROR = "'to' must be E.164, e.g. +4917212345678";

const PLATFORM_WARN_EVENT = "platform_spend_warning";

const logWarningFailure = (err) => {
  console.error(`[${PLATFORM_WARN_EVENT}]`, fehlerText(err));
};

const warningDetail = (w) => `summe_cents=${String(w.totalCents)} monat=${w.monthKey}`;

const PLACE_CALL_DENIED_EVENT = "place_call_denied";

const denialAudit = (grund, ctx, detailSuffix = "") => ({
  event: PLACE_CALL_DENIED_EVENT,
  grund,
  detail: `to=${ctx.to} grund=${grund}${detailSuffix}`,
});

export async function ausgehendGesperrt(config, store) {
  if (config.safety.outboundFrozen)
    return { fehler: "Outbound-Anrufe sind derzeit gesperrt (OUTBOUND_FROZEN).", auditZusatz: "" };
  if (await anrufpauseGilt(store))
    return { fehler: "Ausgehende Anrufe sind pausiert (Anrufpause).", auditZusatz: " quelle=anrufpause" };
  return null;
}

const liesSperre = async (store, tenantId) => {
  const sperre = await store.mandantSperreGelesen(tenantId);
  return sperre;
};

const matchesPrefix = (to, codes) => codes.includes("*") || codes.some((c) => to.startsWith(c));
const hourWindowStart = () => new Date(Date.now() - MS_PER_HOUR).toISOString();

export const isTrunkZeroFormatError = (to) => !isDenied(to) && hasTrunkZeroAfterCountryCode(to);

export const hasCountryPrefix = (number, prefix) =>
  typeof number === "string" && number.startsWith(prefix);

function domesticPrefixOf(number) {
  return defaultConfig.billing.voiceTariffDomesticPrefixes.find((p) => hasCountryPrefix(number, p)) ?? null;
}

const soldByPlatform = (fromNumber) => hatKaufbareVorwahl(fromNumber);

function foreignOriginOnHomeCall({ to, fromNumber, tenantCountry }) {
  const targetCountry = countryForE164(to);
  if (!targetCountry || targetCountry !== (tenantCountry ?? "").toUpperCase()) return false;
  return countryForE164(fromNumber) !== targetCountry;
}

export function isDomesticLeg(to, from) {
  const toPrefix = domesticPrefixOf(to);
  return toPrefix !== null && toPrefix === domesticPrefixOf(from);
}

export function tariffCentsPerMin(to, from) {
  return isDomesticLeg(to, from)
    ? defaultConfig.billing.voiceTariffDomesticCents
    : defaultConfig.billing.voiceTariffDefaultCents;
}

const GATE_CHAIN_LENGTH = 17;

function quotaDenialOf(fehler, ctx) {
  return {
    status: fehler.status,
    body: { error: fehler.message },
    audit: denialAudit(fehler.grund, ctx, ` requestedBy=${String(ctx.requestedBy)}`),
  };
}

export function resolveDialTarget({ store, tenantId, to }) {
  const homeCountry = homeCountryCode(
    [store.tenantPrivateNumber(tenantId), findActiveNumber(store.load(), tenantId)?.e164],
    store.tenantGeo(tenantId).country,
  );
  return normalizeDialTarget(to, homeCountry);
}

export function leitungsplatzAblehnung({ ctx, entscheidung }) {
  const gates = gateTexteVon(ctx.language);
  const zusatz = ` tenant=${String(ctx.tenantId)} requestedBy=${String(ctx.requestedBy)}`;
  if (entscheidung === LEITUNGSPLATZ_ENTSCHEIDUNG.KUNDE_VOLL)
    return {
      status: HTTP_TOO_MANY_REQUESTS,
      body: { error: gates.concurrentLimit },
      audit: denialAudit("gleichzeitig_limit", ctx, zusatz),
    };
  return {
    status: HTTP_SERVICE_UNAVAILABLE,
    body: { error: gates.atCapacity },
    audit: denialAudit("ausgelastet", ctx, zusatz),
  };
}

export const GATE_ERROR_GRUND = "gate_error";
export const GATE_ERROR_MESSAGE =
  "Sicherheitspruefung derzeit nicht moeglich. Der Anruf wurde nicht gestartet.";

function torFehlerAblehnung(gate, ctx, fehler) {
  console.error(`[place_call] Gate ${gate.name} fehlgeschlagen:`, Reflect.get(Object(fehler), "message"));
  return {
    status: HTTP_SERVICE_UNAVAILABLE,
    body: { error: GATE_ERROR_MESSAGE },
    audit: denialAudit(GATE_ERROR_GRUND, ctx, ` gate=${gate.name}`),
  };
}

export async function runOutboundGates({ gates, ctx }) {
  return await fuehreToreAus(gates, ctx, torFehlerAblehnung);
}

export const gateTexteVon = (language = STARTSPRACHE) => localeFor(language).gates;

export function klammerImSprechtextAblehnung({ ctx, tenantId }) {
  return {
    status: HTTP_BAD_REQUEST,
    body: { error: gateTexteVon(ctx.language).klammerImSprechtext },
    audit: denialAudit("klammer_im_sprechtext", ctx, ` tenant=${tenantId}`),
  };
}

export function makeOutboundGates({
  store,
  config = defaultConfig,
  requestTenant,
  internalIdentity,
  OWNER_ID,
  TENANT_REJECT,
  audit,
  budgetReservierung = KEINE_DB_RESERVIERUNG,
}) {
  function countryGateAllowed(to, profile) {
    if (!matchesPrefix(to, config.safety.allowedCountryCodes)) return false;
    const p = profile.allowedCountryCodes;
    return !p?.length || matchesPrefix(to, p);
  }

  const perTargetWindowStart = () =>
    new Date(Date.now() - config.safety.perTargetWindowMs).toISOString();
  async function tenantHourReached(profile, tenantId) {
    const limit =
      profile.maxCallsPerHour == null
        ? config.safety.maxCallsPerHour
        : Math.min(config.safety.maxCallsPerHour, profile.maxCallsPerHour);
    return (await store.countOutboundCallsSince(hourWindowStart(), { tenantId })) >= limit;
  }
  function ownNumberExempt(tenantId, to) {
    return ownerSelfCallGranted({
      to,
      ownNumber: () => store.tenantPrivateNumber(tenantId),
      tenantId,
      enabled: config.voice.ownerSelfCallEnabled,
      allowedTenantIds: config.voice.ownerSelfCallTenantIds,
    });
  }
  async function perTargetCapReached(tenantId, to) {
    if (ownNumberExempt(tenantId, to)) return false;
    return (
      (await store.countOutboundCallsSince(perTargetWindowStart(), { tenantId, to })) >=
      config.safety.perTargetCallCap
    );
  }

  const sperrenJeAnfrage = new WeakMap();

  function sperreVon(ctx) {
    const sperre = sperrenJeAnfrage.get(ctx) ?? liesSperre(store, ctx.tenantId);
    sperrenJeAnfrage.set(ctx, sperre);
    return sperre;
  }

  async function kycGateError(ctx) {
    if ((await sperreVon(ctx)).kycReached(KYC_OUTBOUND_MIN)) return null;
    return {
      status: 403,
      grund: "kyc",
      message: gateTexteVon(ctx.language).kycInsufficient,
    };
  }

  async function allowlistError(to, { profile, ctx }) {
    const sperre = await sperreVon(ctx);
    if (sperre.inactive())
      return {
        status: 403,
        grund: "abo",
        message: gateTexteVon(ctx.language).subscriptionInactive,
      };
    const hold = sperre.billingHold();
    if (hold)
      return {
        status: 403,
        grund: "billing_hold",
        message: gateTexteVon(ctx.language).billingHold,
      };
    if (profile.unrestricted) return null;
    if (profile.allowedNumbers?.includes(to)) return null;
    if (sperre.activeSubscriber(KYC_OUTBOUND_MIN)) return null;
    return {
      status: 403,
      grund: "allowlist",
      message: gateTexteVon(ctx.language).notAuthorized,
    };
  }

  function planMinutesExhausted(tenantId) {
    const sub = store.tenantSubscription(tenantId);
    const plan = sub.planSlug ? findPlan(sub.planSlug) : null;
    return store.planMinutesExceeded(tenantId, {
      includedMinutes: includedMinutesFor({ plan, subscription: sub }),
      periodStartIso: resolvePeriodStartIso(sub),
    });
  }

  async function callQuotaError(to, caller) {
    const { profile, tenantId, ctx } = caller;
    if (await tenantHourReached(profile, tenantId))
      return { status: 429, grund: "stundenlimit", message: gateTexteVon(ctx.language).hourLimit };
    if (await perTargetCapReached(tenantId, to))
      return { status: 429, grund: "ziel_limit", message: gateTexteVon(ctx.language).perTargetLimit };
    return null;
  }

  async function callQuotaDenial(ctx) {
    const fehler = await callQuotaError(ctx.to, { profile: ctx.profile, tenantId: ctx.tenantId, ctx });
    return fehler ? quotaDenialOf(fehler, ctx) : null;
  }

  async function numberGateError(to, caller) {
    const { profile, ctx } = caller;
    const denied = deniedPrefix(to);
    if (denied)
      return {
        status: 403,
        grund: "denylist",
        praefix: denied,
        message: gateTexteVon(ctx.language).deniedNumber(to),
      };
    if (!E164.test(to)) return { status: 400, grund: "format", message: E164_FORMAT_ERROR };
    if (!countryGateAllowed(to, profile))
      return {
        status: 403,
        grund: "land",
        message: gateTexteVon(ctx.language).countryBlocked(to),
      };
    return (await callQuotaError(to, caller)) ?? (await allowlistError(to, caller));
  }

  function outboundFrom(s, tenantId) {
    const own = findActiveNumber(s, tenantId);
    return own ? { fromNumber: own.e164, provider: own.provider, numberRecord: own } : null;
  }

  function originGateError(ctx) {
    if (soldByPlatform(ctx.fromNumber)) return null;
    const foreign = foreignOriginOnHomeCall({
      to: ctx.to,
      fromNumber: ctx.fromNumber,
      tenantCountry: store.tenantGeo(ctx.tenantId).country,
    });
    if (!foreign) return null;
    return {
      status: 403,
      grund: "herkunft",
      message:
        "Outbound blocked: the active number of this tenant is not registered in the destination country.",
    };
  }

  function tenantBudgetDenial(ctx) {
    const snapshot = store.tenantBudgetSnapshot(ctx.tenantId, config.billing);
    const texts = gateTexteVon(ctx.language);
    if (snapshot.spentCents === null)
      return { grund: "budget_tenant", message: texts.budgetUnreadable };
    return {
      grund: "budget_tenant",
      message: texts.budgetCapReached(eurText(snapshot.spentCents), eurText(snapshot.capCents)),
    };
  }

  const reserveUnreadableDenial = (ctx) => ({
    grund: "reserve_erschoepft",
    message: gateTexteVon(ctx.language).budgetUnreadable,
  });

  function tenantReserveDenial(ctx, remainingCents) {
    const texts = gateTexteVon(ctx.language);
    if (remainingCents === null) return reserveUnreadableDenial(ctx);
    const missingEur = eurText(ctx.reserveCents - remainingCents);
    const monthEnd = spendMonthEndDate(Date.now());
    if (remainingCents > 0)
      return {
        grund: "reserve_ueber_rest",
        message: texts.reserveOverRemaining(missingEur, monthEnd),
      };
    return {
      grund: "reserve_erschoepft",
      message: texts.reserveExhausted(missingEur, monthEnd),
    };
  }

  function claimSpendWarning() {
    try {
      return store.claimPlatformSpendWarning(config.billing, new Date().toISOString());
    } catch (e) {
      logWarningFailure(e);
      return null;
    }
  }

  function reserveLocally(ctx) {
    if (store.tryReserveOutboundBudget(ctx.tenantId, ctx.reserveCents, config.billing)) return { reserved: true };
    if (store.reserveExceedsBudget(ctx.tenantId, ctx.reserveCents, config.billing)) {
      const { remainingCents } = store.tenantBudgetSnapshot(ctx.tenantId, config.billing);
      return { reserved: false, ...tenantReserveDenial(ctx, remainingCents) };
    }
    return { reserved: false, ...reserveUnreadableDenial(ctx) };
  }

  const reserveGraceS = () => Math.ceil(config.safety.reserveReleaseGraceMs / MS_PER_SECOND);

  async function reserveOutcome(ctx) {
    const local = await store.withStoreLock(() => reserveLocally(ctx));
    if (!local.reserved) return local;
    const { capCents } = store.tenantBudgetSnapshot(ctx.tenantId, config.billing);
    const inDatenbank = await budgetReservierung.reservieren({
      callId: ctx.callId,
      tenantId: ctx.tenantId,
      cents: ctx.reserveCents,
      capCents,
      ablaufS: ctx.maxDur + reserveGraceS(),
      cfg: config.billing,
    });
    if (inDatenbank.reserviert) return { reserved: true, warning: await store.withStoreLock(claimSpendWarning) };
    await store.withStoreLock(() => store.releaseOutboundReserveCents(ctx.tenantId, ctx.reserveCents));
    if (inDatenbank.grund === RESERVIERUNG_GRUND.DECKE)
      return {
        reserved: false,
        ...tenantReserveDenial(ctx, inDatenbank.verbleibendCents ?? null),
      };
    return { reserved: false, ...reserveUnreadableDenial(ctx) };
  }

  function emitPlatformSpendWarning(warning) {
    let detail;
    try {
      detail = warningDetail(warning);
      audit(PLATFORM_WARN_EVENT, null, detail);
    } catch (e) {
      logWarningFailure(e);
      return;
    }
    void sendeAusgabenwarnung({ config, warning, detail }).catch(logWarningFailure);
  }

  const deny = (status, body, audit = null) => ({ status, body, audit });

  function brakeSecondsFor(tenantId, tariffCents) {
    return emergencyBrakeSeconds({
      remainingCents: store.tenantBudgetSnapshot(tenantId, config.billing).remainingCents,
      tariffCentsPerMin: tariffCents,
    });
  }

  const gates = [
    {
      name: "outbound_frozen",
      async run(ctx) {
        const sperre = await ausgehendGesperrt(config, store);
        return sperre && deny(
          HTTP_FORBIDDEN,
          { error: sperre.fehler },
          denialAudit("frozen", ctx, sperre.auditZusatz),
        );
      },
    },
    {
      name: "resolve_identity",
      run(ctx) {
        const identity = internalIdentity(ctx.req);
        ctx.requestedBy = identity ?? OWNER_ID;
        ctx.tenantId = requestTenant(ctx.req);
        return null;
      },
    },
    {
      name: "tenant_reject",
      run(ctx) {
        if (ctx.tenantId !== TENANT_REJECT) return null;
        return deny(
          403,
          { error: "Kein Tenant fuer diese Identitaet." },
          denialAudit("tenant_unbekannt", ctx, ` requestedBy=${ctx.requestedBy}`),
        );
      },
    },
    {
      name: "normalize_target",
      run(ctx) {
        ctx.to = resolveDialTarget({
          store,
          tenantId: ctx.tenantId,
          to: ctx.to,
        });
        return null;
      },
    },
    {
      name: "trunk_zero_normalized",
      run(ctx) {
        if (!isTrunkZeroFormatError(ctx.to)) return null;
        return deny(400, { error: E164_FORMAT_ERROR });
      },
    },
    {
      name: "kyc",
      async run(ctx) {
        const e = await kycGateError(ctx);
        if (!e) return null;
        return deny(
          e.status,
          { error: e.message },
          denialAudit(e.grund, ctx, ` tenant=${ctx.tenantId} requestedBy=${ctx.requestedBy}`),
        );
      },
    },
    {
      name: "owner_name",
      run(ctx) {
        ctx.ownerName = store.tenantContext(ctx.tenantId).ownerName;
        if (ctx.ownerName) return null;
        return deny(
          403,
          { error: "Kein registrierter Auftraggeber-Name fuer diesen Tenant." },
          denialAudit("keine_identitaet", ctx, ` tenant=${ctx.tenantId} requestedBy=${ctx.requestedBy}`),
        );
      },
    },
    {
      name: "resolve_profile",
      run(ctx) {
        ctx.profile = store.resolveProfile(ctx.tenantId);
        return null;
      },
    },
    {
      name: "number_gate",
      async run(ctx) {
        const e = await numberGateError(ctx.to, { profile: ctx.profile, tenantId: ctx.tenantId, ctx });
        if (!e) return null;
        if (e.status === 400) return deny(400, { error: e.message });
        const praefix = e.praefix ? ` praefix=${e.praefix}` : "";
        return deny(
          e.status,
          { error: e.message },
          denialAudit(e.grund, ctx, `${praefix} requestedBy=${ctx.requestedBy}`),
        );
      },
    },
    {
      name: "valid_text",
      run(ctx) {
        const err =
          invalidText("objective", ctx.objective) ??
          invalidText("briefing", ctx.b.briefing) ??
          invalidText("constraints", ctx.b.constraints);
        if (!err) return null;
        return deny(400, { error: err });
      },
    },
    {
      name: "valid_mandate",
      run(ctx) {
        const r = validateMandate(ctx.b.mandate);
        if (r.error) return deny(400, { error: r.error });
        ctx.mandate = r.value;
        return null;
      },
    },
    {
      name: "assistant_context",
      run(ctx) {
        ctx.context = null;
        if (!config.tenancy.assistantContextEnabled) return null;
        const r = validateAssistantContext(ctx.b.context);
        if (r.error) return deny(400, { error: r.error });
        ctx.context = r.value;
        return null;
      },
    },
    {
      name: "resolve_outbound",
      run(ctx) {
        const o = outboundFrom(store.load(), ctx.tenantId);
        if (!o) {
          return deny(
            403,
            { error: "Kein aktive Absendernummer fuer diesen Tenant." },
            denialAudit("keine_tenant_nummer", ctx, ` tenant=${ctx.tenantId} requestedBy=${ctx.requestedBy}`),
          );
        }
        ctx.fromNumber = o.fromNumber;
        ctx.outboundProvider = o.provider;
        ctx.numberRecord = o.numberRecord;
        const originError = originGateError(ctx);
        if (!originError) return null;
        return deny(
          originError.status,
          { error: originError.message },
          denialAudit(originError.grund, ctx, ` tenant=${ctx.tenantId} requestedBy=${ctx.requestedBy}`),
        );
      },
    },
    {
      name: "budget",
      run(ctx) {
        if (!store.budgetExceeded(ctx.tenantId, config.billing)) return null;
        const { grund, message } = tenantBudgetDenial(ctx);
        return deny(402, { error: message }, denialAudit(grund, ctx, ` tenant=${ctx.tenantId}`));
      },
    },
    {
      name: "minutes",
      async run(ctx) {
        if (!config.billing.paymentEnabled || ctx.tenantId === BOOTSTRAP_TENANT_ID) return null;
        await store.nutzungsereignisseNachladen?.(ctx.tenantId, {
          abIso: resolvePeriodStartIso(store.tenantSubscription(ctx.tenantId)),
        });
        if (!planMinutesExhausted(ctx.tenantId)) return null;
        return deny(
          402,
          {
            error:
              "Inkludierte Plan-Minuten aufgebraucht. Bitte Tarif anpassen oder neue Abrechnungsperiode abwarten.",
          },
          denialAudit("minutes", ctx, ` tenant=${ctx.tenantId}`),
        );
      },
    },
    {
      name: "compute_reserve",
      run(ctx) {
        const tariffCents = tariffCentsPerMin(ctx.to, ctx.fromNumber);
        ctx.reserveCents = outboundReserveCents(tariffCents);
        ctx.maxDur = brakeSecondsFor(ctx.tenantId, tariffCents);
        return null;
      },
    },
    {
      name: "reserve_budget",
      async run(ctx) {
        let outcome;
        try {
          outcome = await reserveOutcome(ctx);
        } catch (e) {
          console.error(`[place_call] reserve fehlgeschlagen tenant=${ctx.tenantId}:`, Reflect.get(Object(e), "message"));
          return deny(
            402,
            { error: "Reservierung fehlgeschlagen. Bitte erneut versuchen." },
            denialAudit("reserve_error", ctx, ` tenant=${ctx.tenantId}`),
          );
        }
        if (outcome.reserved) {
          if (outcome.warning) emitPlatformSpendWarning(outcome.warning);
          return null;
        }
        return deny(
          402,
          { error: outcome.message },
          denialAudit(outcome.grund, ctx, ` tenant=${ctx.tenantId} requestedBy=${ctx.requestedBy}`),
        );
      },
    },
  ];

  if (gates.length !== GATE_CHAIN_LENGTH)
    throw new Error(
      `Outbound-Gate-Kette: ${String(gates.length)} Glieder gebaut, erwartet ${String(GATE_CHAIN_LENGTH)} - ` +
        "Kette und Sollstaerke (GATE_CHAIN_LENGTH) sind auseinandergelaufen.",
    );

  return { gates, callQuotaDenial };
}
