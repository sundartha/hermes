import type { Request } from "express";
import { MINUTENFAKTOR_SAETZE, config as defaultConfig } from "../config.ts";
import {
  BOOTSTRAP_TENANT_ID,
  KYC_OUTBOUND_MIN,
  resolveProfileFrom,
  countryForE164,
  hatKaufbareVorwahl,
  homeCountryCode,
  normalizeDialTarget,
  KUNDENZUSTAND,
  nummernsperre,
  type GespeicherterAnruf,
  type GespeicherterKunde,
  type GespeicherteNummer,
} from "../begriffe/eingang.ts";
import { calleeIsOwner } from "./callee-is-owner.ts";
import { eingabefehlerKoerper, invalidText, validateAssistantContext, validateMandate } from "../i18n/eingang.ts";
import { liesRestminuten, minutenfaktor, type RestminutenSpeicher } from "../billing/eingang.ts";
import {
  anrufpauseGilt,
  type PausenSpeicher,
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
  HTTP_PAYMENT_REQUIRED,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_TOO_MANY_REQUESTS,
  MS_PER_HOUR,
  jetztMs,
  maskNumber,
} from "../utils/eingang.ts";
import { fuehreToreAus } from "./gates-bestanden.ts";
import type { GatesBestanden, OffeneAblehnung, Tor } from "./gates-bestanden.ts";
import { LEITUNGSPLATZ_ENTSCHEIDUNG } from "./leitungsplaetze.ts";
import { elevenlabsOutbound } from "../elevenlabs/registry.ts";

type Konfiguration = typeof defaultConfig;

type EigeneNummer = Pick<GespeicherteNummer, "e164" | "provider">;

interface Sperre {
  kycReached: (stufe: typeof KYC_OUTBOUND_MIN) => boolean;
  inactive: () => boolean;
  aboZustand: () => GespeicherterKunde["stripeAboZustand"];
  activeSubscriber: (stufe: typeof KYC_OUTBOUND_MIN) => boolean;
}

interface Profil {
  allowedCountryCodes?: readonly string[] | null | undefined;
  maxCallsPerHour?: number | null | undefined;
  unrestricted?: unknown;
  allowedNumbers?: readonly string[] | null | undefined;
}

export interface KundeLesung extends Pick<GespeicherterKunde, "privateNumber" | "country" | "ownerName" | "firstName"> {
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
  tenantSubscription: RestminutenSpeicher["tenantSubscription"];
  activeCallsForSql: (tenantId: string) => Promise<readonly Pick<GespeicherterAnruf, "answeredAt" | "minutenfaktor">[]>;
  withStoreLock: <T>(arbeit: () => T | Promise<T>) => Promise<T>;
  gebuchteSprachminuten: (tenantId: string, abIso: string) => Promise<number>;
  zusatzminuten: (tenantId: string, abIso: string) => Promise<number>;
  preisliste: {
    preisJeMinute: (nummern: { von: string; nach: string }) => Promise<number | null>;
    stand: () => Promise<object | null>;
  };
}

interface Fehlschlag {
  status: number;
  grund: string;
  art?: string;
}

interface AblehnungsKontext {
  to: string;
  tenantId?: string | undefined;
  requestedBy?: string | undefined;
}

interface Koerper {
  briefing?: unknown;
  constraints?: unknown;
  mandate?: unknown;
  context?: unknown;
}

export interface Kontext extends AblehnungsKontext {
  req: Request;
  tenantId: string;
  requestedBy: string;
  callId: string;
  objective: unknown;
  koerper: Koerper;
  kunde: KundeLesung;
  profile: Profil;
  fromNumber: string | null;
  outboundProvider: string | null | undefined;
  minutenfaktor?: number;
  restminuten?: number;
  numberRecord: unknown;
  mandate: unknown;
  context: unknown;
}

type Startwerte = Pick<
  Kontext,
  "tenantId" | "requestedBy" | "kunde" | "profile" | "fromNumber" | "outboundProvider" | "numberRecord" | "mandate" | "context"
>;

export function vorDenToren(): Startwerte {
  return {
    tenantId: "",
    requestedBy: "",
    kunde: { ownerName: null, firstName: null, country: null, privateNumber: null },
    profile: resolveProfileFrom("", null),
    fromNumber: null,
    outboundProvider: null,
    numberRecord: null,
    mandate: null,
    context: null,
  };
}

export const E164_FORMAT_ERROR = "invalid_e164";

const PLACE_CALL_DENIED_EVENT = "place_call_denied";

const denialAudit = (grund: string, ctx: { to: string }, detailSuffix = ""): NonNullable<OffeneAblehnung["audit"]> => ({
  event: PLACE_CALL_DENIED_EVENT,
  grund,
  detail: `to=${maskNumber(ctx.to)} grund=${grund}${detailSuffix}`,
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

const matchesPrefix = (to: string, codes: readonly string[]) => codes.includes("*") || codes.some((code) => to.startsWith(code));
const hourWindowStart = () => new Date(jetztMs() - MS_PER_HOUR).toISOString();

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

export function resolveDialTarget({ kunde, to, eigeneE164 }: { kunde: KundeLesung; to: string; eigeneE164: string | null | undefined }): string {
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

interface Abhaengigkeiten {
  store: Speicher;
  config?: Konfiguration;
  requestTenant: (req: Request) => string;
  internalIdentity: (req: Request) => string | null | undefined;
  OWNER_ID: string;
  TENANT_REJECT: string;
  meldePreislisteAusfall: (fehler: unknown) => void;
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

type SperreVon = (ctx: Kontext) => Promise<Sperre>;
type Kontingentpruefung = (to: string, caller: Aufrufer, zaehle: Zaehlfunktion) => Promise<Fehlschlag | null>;
type Nummernpruefung = (to: string, caller: Aufrufer) => Promise<Fehlschlag | null>;
type EigeneNummern = WeakMap<Kontext, EigeneNummer | null | undefined>;

interface Umgebung {
  store: Speicher;
  config: Konfiguration;
}

type Preisleser = (ctx: Kontext) => Promise<number | null>;

const ergaenze = (ctx: Kontext, felder: Partial<Kontext>): void => {
  Object.assign(ctx, felder);
};

const deny = (status: number, body: OffeneAblehnung["body"], audit: OffeneAblehnung["audit"] = null) => ({
  status,
  body,
  audit,
});

function makeSperrLeser(store: Speicher): SperreVon {
  const sperrenJeAnfrage = new WeakMap<object, Promise<Sperre>>();
  return (ctx) => {
    const sperre = sperrenJeAnfrage.get(ctx) ?? liesSperre(store, ctx.tenantId);
    sperrenJeAnfrage.set(ctx, sperre);
    return sperre;
  };
}

function makeKontingentpruefung(config: Konfiguration): Kontingentpruefung {
  const perTargetWindowStart = () =>
    new Date(jetztMs() - config.safety.perTargetWindowMs).toISOString();
  async function tenantHourReached(profile: Profil, tenantId: string, zaehle: Zaehlfunktion) {
    const limit =
      profile.maxCallsPerHour == null
        ? config.safety.maxCallsPerHour
        : Math.min(config.safety.maxCallsPerHour, profile.maxCallsPerHour);
    return (await zaehle(hourWindowStart(), { tenantId })) >= limit;
  }
  async function perTargetCapReached(ziel: { tenantId: string; to: string; kunde: KundeLesung }, zaehle: Zaehlfunktion) {
    const { tenantId, to, kunde } = ziel;
    if (calleeIsOwner({ to, ownNumber: kunde.privateNumber })) return false;
    return (
      (await zaehle(perTargetWindowStart(), { tenantId, to })) >=
      config.safety.perTargetCallCap
    );
  }

  return async (to, caller, zaehle) => {
    const { profile, tenantId, ctx } = caller;
    if (await tenantHourReached(profile, tenantId, zaehle))
      return { status: HTTP_TOO_MANY_REQUESTS, grund: "stundenlimit" };
    if (await perTargetCapReached({ tenantId, to, kunde: ctx.kunde }, zaehle))
      return { status: HTTP_TOO_MANY_REQUESTS, grund: "ziel_limit" };
    return null;
  };
}

function makeNummernpruefung({
  store,
  config,
  sperreVon,
  callQuotaError,
}: Umgebung & { sperreVon: SperreVon; callQuotaError: Kontingentpruefung }): Nummernpruefung {
  function countryGateAllowed(to: string, profile: Profil) {
    if (!matchesPrefix(to, config.safety.allowedCountryCodes)) return false;
    const erlaubt = profile.allowedCountryCodes;
    return !erlaubt?.length || matchesPrefix(to, erlaubt);
  }

  async function allowlistError(to: string, { profile, ctx }: Aufrufer): Promise<Fehlschlag | null> {
    const sperre = await sperreVon(ctx);
    if (sperre.inactive())
      return {
        status: HTTP_FORBIDDEN,
        grund: "abo",
      };
    const aboZustand = sperre.aboZustand();
    if (aboZustand === KUNDENZUSTAND.ZAHLUNG_OFFEN || aboZustand === KUNDENZUSTAND.BEENDET)
      return {
        status: HTTP_FORBIDDEN,
        grund: "abo",
      };
    if (profile.unrestricted) return null;
    if (profile.allowedNumbers?.includes(to)) return null;
    if (sperre.activeSubscriber(KYC_OUTBOUND_MIN)) return null;
    return {
      status: HTTP_FORBIDDEN,
      grund: "allowlist",
    };
  }

  return async (to, caller) => {
    const { profile } = caller;
    const sperre = nummernsperre(to);
    if (sperre?.grund === "format") return { status: HTTP_BAD_REQUEST, grund: "format" };
    if (sperre)
      return {
        status: HTTP_FORBIDDEN,
        grund: "denylist",
        art: sperre.art,
      };
    if (!countryGateAllowed(to, profile))
      return {
        status: HTTP_FORBIDDEN,
        grund: "land",
      };
    return (await callQuotaError(to, caller, (sinceIso, filter) => store.countOutboundCallsSince(sinceIso, filter))) ?? (await allowlistError(to, caller));
  };
}

function identitaetsTore({
  store,
  config,
  requestTenant,
  internalIdentity,
  OWNER_ID,
  TENANT_REJECT,
}: Omit<Required<Abhaengigkeiten>, "meldePreislisteAusfall">): Tor<Kontext, OffeneAblehnung>[] {
  return [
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
        ergaenze(ctx, { requestedBy: identity ?? OWNER_ID, tenantId: requestTenant(ctx.req) });
        return null;
      },
    },
    {
      name: "tenant_reject",
      run(ctx) {
        if (ctx.tenantId !== TENANT_REJECT) return null;
        return deny(
          HTTP_FORBIDDEN,
          { error: "tenant_unbekannt" },
          denialAudit("tenant_unbekannt", ctx, ` requestedBy=${ctx.requestedBy}`),
        );
      },
    },
    {
      name: "kunde_lesen",
      async run(ctx) {
        ergaenze(ctx, { kunde: await store.kunde(ctx.tenantId) });
        return null;
      },
    },
    {
      name: "klammer_im_sprechtext",
      run(ctx) {
        const { ownerName, firstName } = ctx.kunde;
        if (!elevenlabsOutbound().anrufSprechtextHatKlammer({ ownerName, firstName })) return null;
        return deny(
          HTTP_BAD_REQUEST,
          { error: "klammer_im_sprechtext" },
          denialAudit("klammer_im_sprechtext", ctx, ` tenant=${ctx.tenantId}`),
        );
      },
    },
  ];
}

function zielTore(store: Speicher, eigeneNummern: EigeneNummern): Tor<Kontext, OffeneAblehnung>[] {
  return [
    {
      name: "normalize_target",
      async run(ctx) {
        const eigene = await store.aktiveNummerVon(ctx.tenantId);
        eigeneNummern.set(ctx, eigene);
        ergaenze(ctx, {
          to: resolveDialTarget({
            kunde: ctx.kunde,
            to: ctx.to,
            eigeneE164: eigene?.e164,
          }),
        });
        return null;
      },
    },
  ];
}

function berechtigungsTore(sperreVon: SperreVon, numberGateError: Nummernpruefung): Tor<Kontext, OffeneAblehnung>[] {
  return [
    {
      name: "kyc",
      async run(ctx) {
        if ((await sperreVon(ctx)).kycReached(KYC_OUTBOUND_MIN)) return null;
        return deny(
          HTTP_FORBIDDEN,
          { error: "kyc" },
          denialAudit("kyc", ctx, ` tenant=${ctx.tenantId} requestedBy=${ctx.requestedBy}`),
        );
      },
    },
    {
      name: "owner_name",
      run(ctx) {
        if (ctx.kunde.ownerName) return null;
        return deny(
          HTTP_FORBIDDEN,
          { error: "keine_identitaet" },
          denialAudit("keine_identitaet", ctx, ` tenant=${ctx.tenantId} requestedBy=${ctx.requestedBy}`),
        );
      },
    },
    {
      name: "resolve_profile",
      run(ctx) {
        ergaenze(ctx, { profile: resolveProfileFrom(ctx.tenantId, ctx.kunde.profile) });
        return null;
      },
    },
    {
      name: "number_gate",
      async run(ctx) {
        const fehler = await numberGateError(ctx.to, { profile: ctx.profile, tenantId: ctx.tenantId, ctx });
        if (!fehler) return null;
        const art = fehler.art ? ` art=${fehler.art}` : "";
        return deny(
          fehler.status,
          { error: fehler.grund === "format" ? E164_FORMAT_ERROR : fehler.grund },
          denialAudit(fehler.grund, ctx, `${art} requestedBy=${ctx.requestedBy}`),
        );
      },
    },
  ];
}

function eingabeTore(config: Konfiguration): Tor<Kontext, OffeneAblehnung>[] {
  return [
    {
      name: "valid_text",
      run(ctx) {
        const err =
          invalidText("objective", ctx.objective) ??
          invalidText("briefing", ctx.koerper.briefing) ??
          invalidText("constraints", ctx.koerper.constraints);
        if (!err) return null;
        return deny(HTTP_BAD_REQUEST, eingabefehlerKoerper(err));
      },
    },
    {
      name: "valid_mandate",
      run(ctx) {
        const geprueft = validateMandate(ctx.koerper.mandate);
        if (geprueft.error) return deny(HTTP_BAD_REQUEST, eingabefehlerKoerper(geprueft.error));
        ergaenze(ctx, { mandate: geprueft.value });
        return null;
      },
    },
    {
      name: "assistant_context",
      run(ctx) {
        ergaenze(ctx, { context: null });
        if (!config.tenancy.assistantContextEnabled) return null;
        const geprueft = validateAssistantContext(ctx.koerper.context);
        if (geprueft.error) return deny(HTTP_BAD_REQUEST, eingabefehlerKoerper(geprueft.error));
        ergaenze(ctx, { context: geprueft.value });
        return null;
      },
    },
  ];
}

function outboundFrom(own: EigeneNummer | null | undefined) {
  return own ? { fromNumber: own.e164, provider: own.provider, numberRecord: own } : null;
}

function makePreisleser({ store, meldePreislisteAusfall }: Pick<Abhaengigkeiten, "store" | "meldePreislisteAusfall">): Preisleser {
  return async (ctx) => {
    try {
      const preis = await store.preisliste.preisJeMinute({ von: String(ctx.fromNumber), nach: ctx.to });
      if (preis === null && !(await store.preisliste.stand())) throw new Error("Preisliste ist leer");
      return preis;
    } catch (fehler) {
      meldePreislisteAusfall(fehler);
      throw fehler;
    }
  };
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
    status: HTTP_FORBIDDEN,
    grund: "herkunft",
  };
}

function abschlussTore({ store, config, liesPreis }: Umgebung & { liesPreis: Preisleser }, eigeneNummern: EigeneNummern): Tor<Kontext, OffeneAblehnung>[] {
  return [
    {
      name: "resolve_outbound",
      run(ctx) {
        const absender = outboundFrom(eigeneNummern.get(ctx));
        if (!absender) {
          return deny(
            HTTP_FORBIDDEN,
            { error: "keine_tenant_nummer" },
            denialAudit("keine_tenant_nummer", ctx, ` tenant=${ctx.tenantId} requestedBy=${ctx.requestedBy}`),
          );
        }
        ergaenze(ctx, {
          fromNumber: absender.fromNumber,
          outboundProvider: absender.provider,
          numberRecord: absender.numberRecord,
        });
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
        const ohneMinuten = (zahlen: { minutenfaktor?: number; restminuten?: number } = {}) =>
          deny(HTTP_PAYMENT_REQUIRED, { error: "minutes", ...zahlen }, denialAudit("minutes", ctx, ` tenant=${ctx.tenantId}`));
        const rest = await liesRestminuten({
          store,
          minutenJeTarif: config.billing.minutenJeTarif,
          tenantId: ctx.tenantId,
          jetztMs: jetztMs(),
        });
        if (rest <= 0) return ohneMinuten();
        const preis = await liesPreis(ctx);
        if (preis === null) return deny(HTTP_FORBIDDEN, { error: "kein_preis" }, denialAudit("kein_preis", ctx, ` tenant=${ctx.tenantId}`));
        const faktor = minutenfaktor(preis, MINUTENFAKTOR_SAETZE);
        if (rest < faktor) return ohneMinuten({ minutenfaktor: faktor, restminuten: rest });
        ergaenze(ctx, { minutenfaktor: faktor, restminuten: rest });
        return null;
      },
    },
  ];
}

export function makeOutboundGates({
  store,
  config = defaultConfig,
  requestTenant,
  internalIdentity,
  OWNER_ID,
  TENANT_REJECT,
  meldePreislisteAusfall,
}: Abhaengigkeiten): {
  gates: Tor<Kontext, OffeneAblehnung>[];
  callQuotaDenial: (ctx: Kontext, leser: Zaehlleser) => Promise<OffeneAblehnung | null>;
} {
  const sperreVon = makeSperrLeser(store);
  const callQuotaError = makeKontingentpruefung(config);
  const numberGateError = makeNummernpruefung({ store, config, sperreVon, callQuotaError });
  const eigeneNummern: EigeneNummern = new WeakMap();

  async function callQuotaDenial(ctx: Kontext, leser: Zaehlleser) {
    const fehler = await callQuotaError(ctx.to, { profile: ctx.profile, tenantId: ctx.tenantId, ctx }, leser.zaehleAusgehend);
    return fehler ? quotaDenialOf(fehler, ctx) : null;
  }

  const gates = [
    ...identitaetsTore({ store, config, requestTenant, internalIdentity, OWNER_ID, TENANT_REJECT }),
    ...zielTore(store, eigeneNummern),
    ...berechtigungsTore(sperreVon, numberGateError),
    ...eingabeTore(config),
    ...abschlussTore({ store, config, liesPreis: makePreisleser({ store, meldePreislisteAusfall }) }, eigeneNummern),
  ];

  if (gates.length !== GATE_CHAIN_LENGTH)
    throw new Error(
      `Outbound-Gate-Kette: ${String(gates.length)} Glieder gebaut, erwartet ${String(GATE_CHAIN_LENGTH)} - ` +
        "Kette und Sollstaerke (GATE_CHAIN_LENGTH) sind auseinandergelaufen.",
    );

  return { gates, callQuotaDenial };
}
