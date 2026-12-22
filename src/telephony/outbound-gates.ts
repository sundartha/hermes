import { config as defaultConfig } from "../config.ts";
import { BOOTSTRAP_TENANT_ID, KYC_OUTBOUND_MIN } from "../begriffe/mandant.ts";
import { resolveProfileFrom } from "../begriffe/profil.ts";
import {
  E164,
  countryForE164,
  hatKaufbareVorwahl,
  hasTrunkZeroAfterCountryCode,
  homeCountryCode,
  normalizeDialTarget,
} from "../begriffe/rufnummern.ts";
import { KUNDENZUSTAND } from "../begriffe/abrechnung.ts";
import { ownerSelfCallGranted } from "../callee-is-owner.ts";
import { eingabefehlerKoerper, invalidText, validateAssistantContext, validateMandate } from "../i18n/anruf-eingabe-texte.ts";
import { liesRestminuten } from "../billing/eingang.ts";
import { deniedPrefix, isDenied } from "../begriffe/number-denylist.ts";
import { anrufpauseGilt } from "../utils/anrufpause.ts";
import type { PausenSpeicher } from "../utils/anrufpause.ts";
import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_SERVICE_UNAVAILABLE, HTTP_TOO_MANY_REQUESTS } from "../utils/http.ts";
import { LEITUNGSPLATZ_ENTSCHEIDUNG } from "../store.js";
import { fuehreToreAus } from "./gates-bestanden.ts";
import { MS_PER_HOUR } from "../utils/timer.ts";
import type { GatesBestanden, OffeneAblehnung, Tor } from "./gates-bestanden.ts";
import { jetztMs } from "../utils/zeitquelle.ts";

type Konfiguration = typeof defaultConfig;

interface EigeneNummer {
  e164: string;
  provider?: string | undefined;
}

interface Sperre {
  kycReached: (stufe: typeof KYC_OUTBOUND_MIN) => boolean;
  inactive: () => boolean;
  aboZustand: () => string | null;
  activeSubscriber: (stufe: typeof KYC_OUTBOUND_MIN) => boolean;
}

interface Profil {
  allowedCountryCodes?: readonly string[] | null | undefined;
  maxCallsPerHour?: number | null | undefined;
  unrestricted?: unknown;
  allowedNumbers?: readonly string[] | null | undefined;
}

interface Abonnement {
  planSlug?: string | undefined;
  currentPeriodStart?: number | null | undefined;
  currentPeriodEnd?: number | null | undefined;
}

export interface KundeLesung {
  privateNumber?: string | null | undefined;
  country?: string | null | undefined;
  ownerName?: string | null | undefined;
  profile?: Parameters<typeof resolveProfileFrom>[1];
}

interface Speicher extends PausenSpeicher {
  mandantSperreGelesen: (tenantId: string) => Sperre | Promise<Sperre>;
  kunde: (tenantId: string) => Promise<KundeLesung>;
  aktiveNummerVon: (tenantId: string) => Promise<EigeneNummer | null | undefined>;
  countOutboundCallsSince: (
    sinceIso: string,
    filter: { tenantId: string; to?: string },
  ) => number | Promise<number>;
  tenantSubscription: (tenantId: string) => Abonnement;
  activeCallsForSql: (tenantId: string) => Promise<readonly { answeredAt?: string | number | null }[]>;
  withStoreLock: <T>(arbeit: () => T | Promise<T>) => Promise<T>;
  gebuchteSprachminuten: (tenantId: string, abIso: string) => Promise<number>;
}

interface Fehlschlag {
  status: number;
  grund: string;
  praefix?: string;
}

interface AblehnungsKontext {
  to: string;
  language?: string | undefined;
  tenantId?: string | undefined;
  requestedBy?: string | undefined;
}

interface Koerper {
  briefing?: unknown;
  constraints?: unknown;
  mandate?: unknown;
  context?: unknown;
}

interface Kontext extends AblehnungsKontext {
  req: unknown;
  tenantId: string;
  requestedBy: string;
  callId: string;
  objective: unknown;
  b: Koerper;
  kunde: KundeLesung;
  ownerName: string | null | undefined;
  profile: Profil;
  fromNumber: string | null;
  outboundProvider: string | undefined;
  numberRecord: unknown;
  mandate: unknown;
  context: unknown;
}

export const E164_FORMAT_ERROR = "invalid_e164";

const PLACE_CALL_DENIED_EVENT = "place_call_denied";

const denialAudit = (grund: string, ctx: { to: string }, detailSuffix = ""): NonNullable<OffeneAblehnung["audit"]> => ({
  event: PLACE_CALL_DENIED_EVENT,
  grund,
  detail: `to=${ctx.to} grund=${grund}${detailSuffix}`,
});

export async function ausgehendGesperrt(
  config: Konfiguration,
  store: PausenSpeicher,
): Promise<{ auditZusatz: string } | null> {
  if (config.safety.outboundFrozen) return { auditZusatz: "" };
  if (await anrufpauseGilt(store)) return { auditZusatz: " quelle=anrufpause" };
  return null;
}

const liesSperre = async (store: Speicher, tenantId: string) => {
  const sperre = await store.mandantSperreGelesen(tenantId);
  return sperre;
};

const matchesPrefix = (to: string, codes: readonly string[]) => codes.includes("*") || codes.some((c) => to.startsWith(c));
const hourWindowStart = () => new Date(jetztMs() - MS_PER_HOUR).toISOString();

export const isTrunkZeroFormatError = (to: string): boolean => !isDenied(to) && hasTrunkZeroAfterCountryCode(to);

const soldByPlatform = (fromNumber: unknown) => hatKaufbareVorwahl(fromNumber);

function foreignOriginOnHomeCall({ to, fromNumber, tenantCountry }: {
  to: string;
  fromNumber: string | null;
  tenantCountry: string | null | undefined;
}) {
  const targetCountry = countryForE164(to);
  if (!targetCountry || targetCountry !== (tenantCountry ?? "").toUpperCase()) return false;
  return countryForE164(fromNumber) !== targetCountry;
}

const GATE_CHAIN_LENGTH = 15;

function quotaDenialOf(fehler: Fehlschlag, ctx: AblehnungsKontext): OffeneAblehnung {
  return {
    status: fehler.status,
    body: { error: fehler.grund },
    audit: denialAudit(fehler.grund, ctx, ` requestedBy=${String(ctx.requestedBy)}`),
  };
}

export function resolveDialTarget({ kunde, to, eigeneE164 }: { kunde: KundeLesung; to: string; eigeneE164: string | undefined }): string {
  const homeCountry = homeCountryCode([kunde.privateNumber, eigeneE164], kunde.country);
  return normalizeDialTarget(to, homeCountry);
}

export function leitungsplatzAblehnung({ ctx, entscheidung }: { ctx: AblehnungsKontext; entscheidung: unknown }): OffeneAblehnung {
  const zusatz = ` tenant=${String(ctx.tenantId)} requestedBy=${String(ctx.requestedBy)}`;
  if (entscheidung === LEITUNGSPLATZ_ENTSCHEIDUNG.KUNDE_VOLL)
    return {
      status: HTTP_TOO_MANY_REQUESTS,
      body: { error: "gleichzeitig_limit" },
      audit: denialAudit("gleichzeitig_limit", ctx, zusatz),
    };
  return {
    status: HTTP_SERVICE_UNAVAILABLE,
    body: { error: "ausgelastet" },
    audit: denialAudit("ausgelastet", ctx, zusatz),
  };
}

export const GATE_ERROR_GRUND = "gate_error";

function torFehlerAblehnung<K extends { to: string }>(gate: Tor<K, OffeneAblehnung>, ctx: K, fehler: unknown): OffeneAblehnung {
  console.error(`[place_call] Gate ${gate.name} fehlgeschlagen:`, Reflect.get(Object(fehler), "message"));
  return {
    status: HTTP_SERVICE_UNAVAILABLE,
    body: { error: GATE_ERROR_GRUND },
    audit: denialAudit(GATE_ERROR_GRUND, ctx, ` gate=${gate.name}`),
  };
}

export async function runOutboundGates<K extends { to: string }>({
  gates,
  ctx,
}: {
  gates: readonly Tor<K, OffeneAblehnung>[];
  ctx: K;
}): Promise<OffeneAblehnung | GatesBestanden> {
  return await fuehreToreAus(gates, ctx, torFehlerAblehnung);
}

export function klammerImSprechtextAblehnung({ ctx, tenantId }: { ctx: AblehnungsKontext; tenantId: string }): OffeneAblehnung {
  return {
    status: HTTP_BAD_REQUEST,
    body: { error: "klammer_im_sprechtext" },
    audit: denialAudit("klammer_im_sprechtext", ctx, ` tenant=${tenantId}`),
  };
}

interface Abhaengigkeiten {
  store: Speicher;
  config?: Konfiguration;
  requestTenant: (req: unknown) => string;
  internalIdentity: (req: unknown) => string | null | undefined;
  OWNER_ID: string;
  TENANT_REJECT: string;
}

type Zaehlfunktion = (sinceIso: string, filter: { tenantId: string; to?: string }) => number | Promise<number>;

interface Zaehlleser {
  zaehleAusgehend: Zaehlfunktion;
}

interface Aufrufer {
  profile: Profil;
  tenantId: string;
  ctx: Kontext;
}

export function makeOutboundGates({
  store,
  config = defaultConfig,
  requestTenant,
  internalIdentity,
  OWNER_ID,
  TENANT_REJECT,
}: Abhaengigkeiten): {
  gates: Tor<Kontext, OffeneAblehnung>[];
  callQuotaDenial: (ctx: Kontext, leser: Zaehlleser) => Promise<OffeneAblehnung | null>;
} {
  function countryGateAllowed(to: string, profile: Profil) {
    if (!matchesPrefix(to, config.safety.allowedCountryCodes)) return false;
    const p = profile.allowedCountryCodes;
    return !p?.length || matchesPrefix(to, p);
  }

  const perTargetWindowStart = () =>
    new Date(jetztMs() - config.safety.perTargetWindowMs).toISOString();
  async function tenantHourReached(profile: Profil, tenantId: string, zaehle: Zaehlfunktion) {
    const limit =
      profile.maxCallsPerHour == null
        ? config.safety.maxCallsPerHour
        : Math.min(config.safety.maxCallsPerHour, profile.maxCallsPerHour);
    return (await zaehle(hourWindowStart(), { tenantId })) >= limit;
  }
  function ownNumberExempt(tenantId: string, to: string, kunde: KundeLesung) {
    return ownerSelfCallGranted({
      to,
      ownNumber: () => kunde.privateNumber,
      tenantId,
      enabled: config.voice.ownerSelfCallEnabled,
      allowedTenantIds: config.voice.ownerSelfCallTenantIds,
    });
  }
  async function perTargetCapReached(ziel: { tenantId: string; to: string; kunde: KundeLesung }, zaehle: Zaehlfunktion) {
    const { tenantId, to, kunde } = ziel;
    if (ownNumberExempt(tenantId, to, kunde)) return false;
    return (
      (await zaehle(perTargetWindowStart(), { tenantId, to })) >=
      config.safety.perTargetCallCap
    );
  }

  const sperrenJeAnfrage = new WeakMap<object, Promise<Sperre>>();

  function sperreVon(ctx: Kontext) {
    const sperre = sperrenJeAnfrage.get(ctx) ?? liesSperre(store, ctx.tenantId);
    sperrenJeAnfrage.set(ctx, sperre);
    return sperre;
  }

  async function kycGateError(ctx: Kontext): Promise<Fehlschlag | null> {
    if ((await sperreVon(ctx)).kycReached(KYC_OUTBOUND_MIN)) return null;
    return {
      status: 403,
      grund: "kyc",
    };
  }

  async function allowlistError(to: string, { profile, ctx }: Aufrufer): Promise<Fehlschlag | null> {
    const sperre = await sperreVon(ctx);
    if (sperre.inactive())
      return {
        status: 403,
        grund: "abo",
      };
    const aboZustand = sperre.aboZustand();
    if (aboZustand === KUNDENZUSTAND.ZAHLUNG_OFFEN || aboZustand === KUNDENZUSTAND.BEENDET)
      return {
        status: 403,
        grund: "abo",
      };
    if (profile.unrestricted) return null;
    if (profile.allowedNumbers?.includes(to)) return null;
    if (sperre.activeSubscriber(KYC_OUTBOUND_MIN)) return null;
    return {
      status: 403,
      grund: "allowlist",
    };
  }

  async function callQuotaError(to: string, caller: Aufrufer, zaehle: Zaehlfunktion): Promise<Fehlschlag | null> {
    const { profile, tenantId, ctx } = caller;
    if (await tenantHourReached(profile, tenantId, zaehle))
      return { status: 429, grund: "stundenlimit" };
    if (await perTargetCapReached({ tenantId, to, kunde: ctx.kunde }, zaehle))
      return { status: 429, grund: "ziel_limit" };
    return null;
  }

  async function callQuotaDenial(ctx: Kontext, leser: Zaehlleser) {
    const fehler = await callQuotaError(ctx.to, { profile: ctx.profile, tenantId: ctx.tenantId, ctx }, leser.zaehleAusgehend);
    return fehler ? quotaDenialOf(fehler, ctx) : null;
  }

  async function numberGateError(to: string, caller: Aufrufer): Promise<Fehlschlag | null> {
    const { profile } = caller;
    const denied = deniedPrefix(to);
    if (denied)
      return {
        status: 403,
        grund: "denylist",
        praefix: denied,
      };
    if (!E164.test(to)) return { status: 400, grund: "format" };
    if (!countryGateAllowed(to, profile))
      return {
        status: 403,
        grund: "land",
      };
    return (await callQuotaError(to, caller, (sinceIso, filter) => store.countOutboundCallsSince(sinceIso, filter))) ?? (await allowlistError(to, caller));
  }

  function outboundFrom(own: EigeneNummer | null | undefined) {
    return own ? { fromNumber: own.e164, provider: own.provider, numberRecord: own } : null;
  }

  function originGateError(ctx: Kontext): Fehlschlag | null {
    if (soldByPlatform(ctx.fromNumber)) return null;
    const foreign = foreignOriginOnHomeCall({
      to: ctx.to,
      fromNumber: ctx.fromNumber,
      tenantCountry: ctx.kunde.country,
    });
    if (!foreign) return null;
    return {
      status: 403,
      grund: "herkunft",
    };
  }

  const eigeneNummern = new WeakMap<Kontext, EigeneNummer | null | undefined>();

  const deny = (status: number, body: { error: string }, audit: OffeneAblehnung["audit"] = null) => ({
    status,
    body,
    audit,
  });

  const gates: Tor<Kontext, OffeneAblehnung>[] = [
    {
      name: "outbound_frozen",
      async run(ctx) {
        const sperre = await ausgehendGesperrt(config, store);
        return sperre && deny(
          HTTP_FORBIDDEN,
          { error: "frozen" },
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
          { error: "tenant_unbekannt" },
          denialAudit("tenant_unbekannt", ctx, ` requestedBy=${ctx.requestedBy}`),
        );
      },
    },
    {
      name: "kunde_lesen",
      async run(ctx) {
        ctx.kunde = await store.kunde(ctx.tenantId);
        return null;
      },
    },
    {
      name: "normalize_target",
      async run(ctx) {
        const eigene = await store.aktiveNummerVon(ctx.tenantId);
        eigeneNummern.set(ctx, eigene);
        ctx.to = resolveDialTarget({
          kunde: ctx.kunde,
          to: ctx.to,
          eigeneE164: eigene?.e164,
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
          { error: e.grund },
          denialAudit(e.grund, ctx, ` tenant=${ctx.tenantId} requestedBy=${ctx.requestedBy}`),
        );
      },
    },
    {
      name: "owner_name",
      run(ctx) {
        ctx.ownerName = ctx.kunde.ownerName;
        if (ctx.ownerName) return null;
        return deny(
          403,
          { error: "keine_identitaet" },
          denialAudit("keine_identitaet", ctx, ` tenant=${ctx.tenantId} requestedBy=${ctx.requestedBy}`),
        );
      },
    },
    {
      name: "resolve_profile",
      run(ctx) {
        ctx.profile = resolveProfileFrom(ctx.tenantId, ctx.kunde.profile);
        return null;
      },
    },
    {
      name: "number_gate",
      async run(ctx) {
        const e = await numberGateError(ctx.to, { profile: ctx.profile, tenantId: ctx.tenantId, ctx });
        if (!e) return null;
        if (e.status === 400) return deny(400, { error: E164_FORMAT_ERROR });
        const praefix = e.praefix ? ` praefix=${e.praefix}` : "";
        return deny(
          e.status,
          { error: e.grund },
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
        return deny(400, eingabefehlerKoerper(err));
      },
    },
    {
      name: "valid_mandate",
      run(ctx) {
        const r = validateMandate(ctx.b.mandate);
        if (r.error) return deny(400, eingabefehlerKoerper(r.error));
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
        if (r.error) return deny(400, eingabefehlerKoerper(r.error));
        ctx.context = r.value;
        return null;
      },
    },
    {
      name: "resolve_outbound",
      run(ctx) {
        const o = outboundFrom(eigeneNummern.get(ctx));
        if (!o) {
          return deny(
            403,
            { error: "keine_tenant_nummer" },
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
          { error: originError.grund },
          denialAudit(originError.grund, ctx, ` tenant=${ctx.tenantId} requestedBy=${ctx.requestedBy}`),
        );
      },
    },
    {
      name: "minutes",
      async run(ctx) {
        if (ctx.tenantId === BOOTSTRAP_TENANT_ID) return null;
        const rest = await liesRestminuten({
          store,
          minutenJeTarif: config.billing.minutenJeTarif,
          tenantId: ctx.tenantId,
          jetztMs: jetztMs(),
        });
        if (rest > 0) return null;
        return deny(
          402,
          { error: "minutes" },
          denialAudit("minutes", ctx, ` tenant=${ctx.tenantId}`),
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
