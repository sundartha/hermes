import { preisAbNaechsterAbbuchung, preisNachRabatt, type Rabattstand } from "./abo-preis.ts";
import { activatePaidTenant, profileAuditDetail } from "./activation.ts";
import { provisionAuditDetail, provisionWiederholen } from "./provision-outcome.ts";
import { bindPaymentMethodOnTenant, hasCardOnFile } from "./card-setup.ts";
import { attemptContractEndCleanup } from "./contract-end-cleanup.ts";
import { ABGLEICH_ERGEBNIS, KUNDENZUSTAND, kundenzustandAus, type Kundenzustand } from "./kundenzustand.ts";
import { tenantGeoForCountry } from "../begriffe/eingang.ts";
import { tenantHasLiveNumber } from "../store/eingang.js";
import { tarifZuPreis } from "./subscribe.ts";
import { vertragsdatum } from "./abo-entscheidung.ts";
import { vorgemerkterWechsel } from "./abo-lage.ts";
import { mitEinzelheiten } from "./abo-stand.ts";
import { nacheinanderJeSchluessel, type SperreStore } from "./abrechnungs-sperre.ts";
import { offenePaketeNachfuehren, type GutschriftDienste } from "./minutenpaket-gutschrift.ts";
import { paketrestMitnehmen, type RestSpeicher } from "./minutenpaket-rest.ts";
import type { KundenmailAuftrag } from "./kundenmail-lauf.ts";
import { kontingentFuerTarif } from "./restminuten.ts";
import { MS_PER_SECOND, jetztDatum, jetztMs, zaehleAboKonflikt } from "../utils/eingang.ts";

type ActivationArgs = Parameters<typeof activatePaidTenant>[0];
type CleanupArgs = Parameters<typeof attemptContractEndCleanup>[0];
type CardStore = Parameters<typeof bindPaymentMethodOnTenant>[0];
type Aktivierung = Awaited<ReturnType<typeof activatePaidTenant>>;

export interface GeleseneAbos {
  abos: unknown[];
  gelesenAm: string;
}

type Kaufmandant = { id?: string | undefined; gelesen?: GeleseneAbos | undefined } | null | undefined;

export type MandantFuerStripeKunde = (kunde: string) => Promise<Kaufmandant> | Kaufmandant;

interface AboPatch {
  zustand: string;
  subscriptionId: string | null;
  planSlug?: string;
  preisKennung?: string | null;
  currentPeriodStart?: number;
  currentPeriodEnd?: number;
  endetAm?: number | null;
  cancelAtPeriodEnd?: boolean;
}

interface Gelesen {
  abo: {
    subscriptionId?: string | null | undefined;
    zustand?: string | null | undefined;
    planSlug?: string | null | undefined;
    preisKennung?: string | null | undefined;
    currentPeriodStart?: number | null | undefined;
    currentPeriodEnd?: number | null | undefined;
    endetAm?: number | null | undefined;
    cancelAtPeriodEnd?: boolean | undefined;
  };
  stripe: { customerId?: string | null | undefined; paymentMethodId?: string | null | undefined };
}

type Store = {
  aboGelesen: (tenant: string) => Promise<Gelesen>;
  ensureTenant: (tenant: string) => Promise<boolean>;
  setTenantSubscription: (tenant: string, patch: AboPatch) => unknown;
  nummernbildVon: (tenant: string) => Promise<Parameters<typeof tenantHasLiveNumber>[0]>;
  setTenantGeo: (tenant: string, geo: ReturnType<typeof tenantGeoForCountry>) => Promise<unknown>;
  setSuspendedAtIfAbsent: (tenant: string) => Promise<unknown>;
  kundenmailVormerken: (auftrag: KundenmailAuftrag) => Promise<unknown>;
  kundenmailVerwerfen: (verwurf: { thema: string; tenantId: string; aboKennung: string; jetzt: Date }) => Promise<unknown>;
  kundenmailFreigeben: (freigabe: {
    anlass: string;
    tenantId: string;
    aboKennung: string;
    planSlug: string | null;
    daten: Record<string, unknown>;
    jetzt: Date;
  }) => Promise<unknown>;
  stripeEreignisRegister?: SperreStore["stripeEreignisRegister"];
  stripeAbgleich: {
    melde: (kunde: string) => Promise<string>;
    uhr: () => Promise<string>;
    ergebnisSeit: (kunde: string, zeit: string) => Promise<AbgleichErgebnis | null>;
    erledige: (kunde: string, gelesen: { gelesenAm: string; ergebnis?: AbgleichErgebnis }) => Promise<void>;
    lage: (kunde: string) => Promise<{ gemeldetAm: string; offen: boolean; ergebnis: AbgleichErgebnis | null } | null>;
    vermerkeFehlversuch: (kunde: string, versuch: { seit: string; naechster: (versuche: number) => Date }) => Promise<void>;
  };
} & ActivationArgs["store"] &
  CardStore &
  CleanupArgs["store"] &
  RestSpeicher &
  GutschriftDienste["store"];

interface Billing extends Pick<GutschriftDienste["billing"], "retrieveInvoice" | "voidInvoice"> {
  listCustomerSubscriptions: (customerId: string) => Promise<unknown[]>;
  retrieveSubscriptionDetails: (subscriptionId: string) => Promise<unknown>;
  retrievePaymentMethodType: (paymentMethodId: string) => Promise<string | null>;
}

type Audit = (action: string, req: unknown, detail: string) => unknown;

export interface AbgleichAbhaengigkeiten {
  tenant: string;
  seit?: string | undefined;
  gelesen?: GeleseneAbos | undefined;
  deps: {
    store: Store;
    billing: NonNullable<Billing>;
    config: { billing: Record<"stripeStarterPriceId" | "stripePlusPriceId" | "stripeBusinessPriceId", string> & GutschriftDienste["config"]["billing"]; server: { publicUrl: string } };
    accounts: ActivationArgs["accounts"];
    sessions: { invalidateByTenant: (tenant: string) => Promise<unknown> };
    provision: ActivationArgs["provision"];
    numberProvisioner: CleanupArgs["numberProvisioner"];
    nummernFreigabe: CleanupArgs["nummernFreigabe"];
    auditStore: NonNullable<CleanupArgs["auditStore"]>;
    sipRegistrar?: CleanupArgs["sipRegistrar"];
    audit?: Audit | undefined;
    req?: unknown;
  };
}

export interface AbgleichErgebnis {
  ergebnis: Kundenzustand["ergebnis"] | null;
  stripeFehler: boolean;
  aktivierung: Pick<Aktivierung, "activated" | "provisioned" | "profile"> | null;
}

async function typDerZahlungsart(billing: NonNullable<Billing>, zustand: Kundenzustand, id: string): Promise<string | null> {
  if (zustand.paymentMethodType) return zustand.paymentMethodType;
  try {
    return await billing.retrievePaymentMethodType(id);
  } catch {
    return null;
  }
}

async function zahlungsartBinden(
  { tenant, deps }: AbgleichAbhaengigkeiten,
  zustand: Kundenzustand,
  { stripe }: Gelesen,
): Promise<void> {
  const { store, billing } = deps;
  const id = zustand.paymentMethodId;
  if (!id || !stripe.customerId) return;
  if (hasCardOnFile(stripe)) return;
  const typ = await typDerZahlungsart(billing, zustand, id);
  await bindPaymentMethodOnTenant(store, tenant, { paymentMethodId: id, paymentMethodType: typ });
}

async function kopieSchreiben({ tenant, deps }: AbgleichAbhaengigkeiten, zustand: Kundenzustand): Promise<void> {
  const patch: AboPatch = { zustand: zustand.ergebnis, subscriptionId: zustand.aboKennung };
  if (zustand.ergebnis !== KUNDENZUSTAND.BEENDET) {
    if (zustand.planSlug) {
      patch.planSlug = zustand.planSlug;
      patch.preisKennung = zustand.preisKennung;
    }
    if (zustand.currentPeriodStart != null) patch.currentPeriodStart = zustand.currentPeriodStart;
    if (zustand.currentPeriodEnd != null) patch.currentPeriodEnd = zustand.currentPeriodEnd;
    patch.endetAm = zustand.endetAm;
    patch.cancelAtPeriodEnd = zustand.kuendigungVorgemerkt;
  }
  await deps.store.setTenantSubscription(tenant, patch);
}

async function sperren({ tenant, deps }: AbgleichAbhaengigkeiten): Promise<void> {
  const { store, accounts, sessions } = deps;
  await accounts.setStatus(tenant, "suspended");
  await store.setSuspendedAtIfAbsent(tenant);
  await sessions.invalidateByTenant(tenant);
  deps.audit?.("stripe_abgleich_beendet", deps.req, `tenant=${tenant}`);
}

async function nummerFreigeben({ tenant, deps }: AbgleichAbhaengigkeiten): Promise<void> {
  const { store, numberProvisioner, nummernFreigabe, auditStore, sipRegistrar } = deps;
  await attemptContractEndCleanup({ store, numberProvisioner, nummernFreigabe, auditStore, tenantId: tenant, sipRegistrar });
}

async function vermerkLoeschen({ tenant, deps }: AbgleichAbhaengigkeiten): Promise<void> {
  try {
    await deps.store.setContractEndCleanupPending(tenant, { numberReleasePending: false });
  } catch (fehler) {
    const grund = fehler instanceof Error ? fehler.message : String(fehler);
    console.error(`[contract-end] Vermerk loeschen fehlgeschlagen tenant=${tenant}: ${grund}`);
  }
}

async function aktivieren({ tenant, deps }: AbgleichAbhaengigkeiten): Promise<Aktivierung> {
  const { store, accounts, provision } = deps;
  const aktivierung = await activatePaidTenant({ store, accounts, provision, tenant });
  deps.audit?.(
    "stripe_webhook_activate",
    deps.req,
    `tenant=${tenant} ${profileAuditDetail(aktivierung.profile)} ${provisionAuditDetail(aktivierung.provisioned)}`,
  );
  return aktivierung;
}

async function aboEndeVormerken(
  { tenant, deps }: AbgleichAbhaengigkeiten,
  zustand: Kundenzustand,
  planSlugDerKopie: string | null,
): Promise<void> {
  if (!zustand.aboKennung) return;
  const jetzt = jetztDatum();
  const beendetAm = zustand.beendetAm == null ? jetzt : new Date(zustand.beendetAm * MS_PER_SECOND);
  await deps.store.kundenmailVormerken({
    anlass: "abo_ende",
    tenantId: tenant,
    aboKennung: zustand.aboKennung,
    sprache: zustand.sprache,
    planSlug: zustand.planSlug ?? planSlugDerKopie,
    vertragsschlussAt: beendetAm,
    daten: { beendetAm: beendetAm.toISOString() },
    freigeben: true,
    jetzt,
  });
}

async function beendetAnwenden(auftrag: AbgleichAbhaengigkeiten, zustand: Kundenzustand, gelesen: Gelesen): Promise<AbgleichErgebnis> {
  const { tenant } = auftrag;
  const vorher = gelesen.abo;
  if (zustand.aboKennung !== vorher.subscriptionId) {
    console.error(`[abo-abgleich] ${ABGLEICH_ERGEBNIS.WEISS_NICHT} tenant=${tenant} abos=${zustand.kennungen.join(",")}`);
    return { ergebnis: ABGLEICH_ERGEBNIS.WEISS_NICHT, stripeFehler: false, aktivierung: null };
  }
  if (vorher.zustand !== KUNDENZUSTAND.BEENDET) await sperren(auftrag);
  if (vorher.zustand === KUNDENZUSTAND.AKTIV || vorher.zustand === KUNDENZUSTAND.ZAHLUNG_OFFEN) {
    await aboEndeVormerken(auftrag, zustand, vorher.planSlug ?? null);
  }
  await kopieSchreiben(auftrag, zustand);
  await nummerFreigeben(auftrag);
  return { ergebnis: zustand.ergebnis, stripeFehler: false, aktivierung: null };
}

async function kuendigungVormerken(
  { tenant, deps }: AbgleichAbhaengigkeiten,
  zustand: Kundenzustand,
): Promise<void> {
  const { aboKennung } = zustand;
  if (aboKennung == null) return;
  const jetzt = jetztDatum();
  const eingang = zustand.gekuendigtAm == null ? jetzt : new Date(zustand.gekuendigtAm * MS_PER_SECOND);
  const endetAm = zustand.endetAm ?? zustand.currentPeriodEnd;
  await deps.store.kundenmailVormerken({
    anlass: "kuendigung",
    thema: "kuendigung",
    stand: String(zustand.gekuendigtAm ?? zustand.endetAm ?? Math.floor(eingang.getTime() / MS_PER_SECOND)),
    tenantId: tenant,
    aboKennung,
    sprache: zustand.sprache,
    planSlug: zustand.planSlug,
    vertragsschlussAt: eingang,
    daten: { eingang: eingang.toISOString(), endetAm: endetAm == null ? null : new Date(endetAm * MS_PER_SECOND).toISOString() },
    freigeben: true,
    jetzt,
  });
}

async function kuendigungVerwerfen({ tenant, deps }: AbgleichAbhaengigkeiten, zustand: Kundenzustand): Promise<void> {
  if (zustand.aboKennung == null) return;
  await deps.store.kundenmailVerwerfen({ thema: "kuendigung", tenantId: tenant, aboKennung: zustand.aboKennung, jetzt: jetztDatum() });
}

function rabattstandVon({ preisCents: listenpreisCents, monatCents, rabattEnden, currentPeriodEnd: periodenende }: Kundenzustand): Rabattstand {
  return { listenpreisCents, monatCents, rabattEnden, periodenende };
}

async function ruecknahmeVormerken(
  { tenant, deps }: AbgleichAbhaengigkeiten,
  zustand: Kundenzustand,
): Promise<void> {
  const { aboKennung, currentPeriodEnd } = zustand;
  if (aboKennung == null) return;
  const jetzt = jetztDatum();
  await deps.store.kundenmailVormerken({
    anlass: "ruecknahme",
    thema: "kuendigung",
    tenantId: tenant,
    aboKennung,
    sprache: zustand.sprache,
    planSlug: zustand.planSlug,
    vertragsschlussAt: jetzt,
    daten: {
      naechsteAbbuchung: currentPeriodEnd == null ? null : new Date(currentPeriodEnd * MS_PER_SECOND).toISOString(),
      ...preisAbNaechsterAbbuchung(rabattstandVon(zustand)),
    },
    freigeben: true,
    jetzt,
  });
}

function tarifBlieb(davor: Gelesen["abo"], zustand: Kundenzustand): boolean {
  return davor.planSlug == null || davor.planSlug === zustand.planSlug;
}

async function laeuftWieBisher(
  { deps }: AbgleichAbhaengigkeiten,
  zustand: Kundenzustand,
  davor: Gelesen["abo"],
): Promise<boolean> {
  if (!tarifBlieb(davor, zustand)) return false;
  const { aboKennung, zeitplanKennung } = zustand;
  if (aboKennung == null || zeitplanKennung == null) return true;
  const laufend = await mitEinzelheiten(deps.billing, { ...zustand, aboKennung });
  const wechsel = vorgemerkterWechsel(laufend, tarifZuPreis(deps.config), jetztMs() / MS_PER_SECOND);
  return wechsel.ok && wechsel.wert === null;
}

async function kuendigungNachfuehren(auftrag: AbgleichAbhaengigkeiten, zustand: Kundenzustand, davor: Gelesen["abo"]): Promise<void> {
  const warVorgemerkt = zustand.aboKennung === davor.subscriptionId && (davor.cancelAtPeriodEnd === true || davor.endetAm != null);
  if (zustand.kuendigungVorgemerkt && !warVorgemerkt) await kuendigungVormerken(auftrag, zustand);
  if (!zustand.kuendigungVorgemerkt && warVorgemerkt) {
    await kuendigungVerwerfen(auftrag, zustand);
    if (await laeuftWieBisher(auftrag, zustand, davor)) await ruecknahmeVormerken(auftrag, zustand);
  }
}

function preisUndMinuten({ deps }: AbgleichAbhaengigkeiten, zustand: Kundenzustand) {
  const { planSlug, preisKennung } = zustand;
  return {
    ...preisNachRabatt(rabattstandVon(zustand)),
    minuten: kontingentFuerTarif(deps.config.billing.minutenJeTarif, planSlug, preisKennung),
  };
}

function vertragsdaten(auftrag: AbgleichAbhaengigkeiten, zustand: Kundenzustand) {
  return { ...preisUndMinuten(auftrag, zustand), ...zustand.kaufbetraege };
}

async function vertragVormerken(auftrag: AbgleichAbhaengigkeiten, zustand: Kundenzustand): Promise<void> {
  const { tenant, deps } = auftrag;
  if (!zustand.aboKennung) return;
  const jetzt = jetztDatum();
  await deps.store.kundenmailVormerken({
    anlass: "vertrag",
    tenantId: tenant,
    aboKennung: zustand.aboKennung,
    sprache: zustand.sprache,
    planSlug: zustand.planSlug,
    vertragsschlussAt: vertragsdatum(zustand.abgeschlossenAm, jetzt),
    daten: vertragsdaten(auftrag, zustand),
    freigeben: zustand.ergebnis === KUNDENZUSTAND.AKTIV,
    jetzt,
  });
}

async function vertragFreigeben(auftrag: AbgleichAbhaengigkeiten, zustand: Kundenzustand): Promise<void> {
  if (zustand.ergebnis !== KUNDENZUSTAND.AKTIV || !zustand.aboKennung) return;
  await auftrag.deps.store.kundenmailFreigeben({
    anlass: "vertrag",
    tenantId: auftrag.tenant,
    aboKennung: zustand.aboKennung,
    planSlug: zustand.planSlug,
    daten: vertragsdaten(auftrag, zustand),
    jetzt: jetztDatum(),
  });
}

async function tarifwechselVormerken(
  auftrag: AbgleichAbhaengigkeiten,
  zustand: Kundenzustand,
  davor: Gelesen["abo"],
): Promise<void> {
  const { tenant, deps } = auftrag;
  const { aboKennung, planSlug } = zustand;
  const alterTarif = davor.planSlug;
  const gewechselt =
    davor.zustand === KUNDENZUSTAND.AKTIV &&
    zustand.ergebnis === KUNDENZUSTAND.AKTIV &&
    aboKennung != null &&
    aboKennung === davor.subscriptionId &&
    planSlug != null &&
    alterTarif != null &&
    alterTarif !== planSlug;
  if (!gewechselt) return;
  const jetzt = jetztDatum();
  await deps.store.kundenmailVormerken({
    anlass: "tarifwechsel",
    thema: "tarif",
    stand: planSlug,
    tenantId: tenant,
    aboKennung,
    sprache: zustand.sprache,
    planSlug,
    vertragsschlussAt: jetzt,
    daten: { alterTarif, ...preisUndMinuten(auftrag, zustand) },
    freigeben: true,
    jetzt,
  });
}

async function zahlungsproblemVormerken(
  { tenant, deps }: AbgleichAbhaengigkeiten,
  zustand: Kundenzustand,
  davor: Gelesen["abo"],
): Promise<void> {
  const { aboKennung, planSlug } = zustand;
  if (aboKennung == null || aboKennung !== davor.subscriptionId) return;
  const jetzt = jetztDatum();
  if (davor.zustand === KUNDENZUSTAND.ZAHLUNG_OFFEN && zustand.ergebnis === KUNDENZUSTAND.AKTIV) {
    await deps.store.kundenmailVerwerfen({ thema: "zahlung", tenantId: tenant, aboKennung, jetzt });
    return;
  }
  if (davor.zustand !== KUNDENZUSTAND.AKTIV || zustand.ergebnis !== KUNDENZUSTAND.ZAHLUNG_OFFEN) return;
  await deps.store.kundenmailVormerken({
    anlass: "zahlungsproblem",
    thema: "zahlung",
    stand: zustand.rechnungKennung ?? String(zustand.currentPeriodStart),
    tenantId: tenant,
    aboKennung,
    sprache: zustand.sprache,
    planSlug: planSlug ?? davor.planSlug ?? null,
    vertragsschlussAt: jetzt,
    daten: {},
    freigeben: true,
    jetzt,
  });
}

async function laufendAnwenden(auftrag: AbgleichAbhaengigkeiten, zustand: Kundenzustand, gelesen: Gelesen): Promise<AbgleichErgebnis> {
  const davor = gelesen.abo;
  const { zustand: vorher } = davor;
  const neuesAbo = zustand.aboKennung !== davor.subscriptionId;
  if (neuesAbo && zustand.rechnungsland && !tenantHasLiveNumber(await auftrag.deps.store.nummernbildVon(auftrag.tenant), auftrag.tenant)) {
    await auftrag.deps.store.setTenantGeo(auftrag.tenant, tenantGeoForCountry(zustand.rechnungsland));
  }
  if (zustand.aboKennung !== davor.subscriptionId) await vertragVormerken(auftrag, zustand);
  await kuendigungNachfuehren(auftrag, zustand, davor);
  await vertragFreigeben(auftrag, zustand);
  await tarifwechselVormerken(auftrag, zustand, davor);
  await zahlungsproblemVormerken(auftrag, zustand, davor);
  await paketrestMitnehmen(auftrag.deps, { tenant: auftrag.tenant, davor, zustand });
  await kopieSchreiben(auftrag, zustand);
  await offenePaketeNachfuehren(auftrag.deps, { tenant: auftrag.tenant, currentPeriodEnd: zustand.currentPeriodEnd });
  if (vorher === KUNDENZUSTAND.BEENDET) await vermerkLoeschen(auftrag);
  await zahlungsartBinden(auftrag, zustand, gelesen);
  const aktivierung = zustand.ergebnis === KUNDENZUSTAND.AKTIV ? await aktivieren(auftrag) : null;
  return {
    ergebnis: zustand.ergebnis,
    stripeFehler: false,
    aktivierung: aktivierung && { activated: aktivierung.activated, provisioned: aktivierung.provisioned, profile: aktivierung.profile },
  };
}

function anwenden(auftrag: AbgleichAbhaengigkeiten, zustand: Kundenzustand, gelesen: Gelesen): Promise<AbgleichErgebnis> {
  return zustand.ergebnis === KUNDENZUSTAND.BEENDET
    ? beendetAnwenden(auftrag, zustand, gelesen)
    : laufendAnwenden(auftrag, zustand, gelesen);
}

async function standAnwenden(auftrag: AbgleichAbhaengigkeiten, abos: unknown[], gelesen: Gelesen): Promise<AbgleichErgebnis> {
  const { tenant, deps } = auftrag;
  const zustand = kundenzustandAus(abos, {
    tarifZuPreis: tarifZuPreis(deps.config),
    kennungInKopie: gelesen.abo.subscriptionId,
  });
  if (zustand.ergebnis === ABGLEICH_ERGEBNIS.WEISS_NICHT || zustand.ergebnis === ABGLEICH_ERGEBNIS.ZWEI_LAUFENDE) {
    if (zustand.ergebnis === ABGLEICH_ERGEBNIS.ZWEI_LAUFENDE) zaehleAboKonflikt();
    console.error(`[abo-abgleich] ${zustand.ergebnis} tenant=${tenant} abos=${zustand.kennungen.join(",")}`);
    return { ergebnis: zustand.ergebnis, stripeFehler: false, aktivierung: null };
  }
  return anwenden(auftrag, zustand, gelesen);
}

async function abosLesen({ tenant, deps }: AbgleichAbhaengigkeiten, kunde: string): Promise<GeleseneAbos | null> {
  const gelesenAm = await deps.store.stripeAbgleich.uhr();
  try {
    return { abos: await deps.billing.listCustomerSubscriptions(kunde), gelesenAm };
  } catch (fehler) {
    const grund = fehler instanceof Error ? fehler.message : String(fehler);
    console.error(`[abo-abgleich] Stripe nicht erreichbar tenant=${tenant}: ${grund}`);
    return null;
  }
}

async function abgleichen(auftrag: AbgleichAbhaengigkeiten, abWann: string): Promise<AbgleichErgebnis> {
  const { tenant, deps } = auftrag;
  const { store } = deps;
  const { stripeAbgleich } = store;
  if (!(await store.ensureTenant(tenant))) throw new Error(`Kunde ${tenant} nicht in der Datenbank lesbar`);
  const gelesen = await store.aboGelesen(tenant);
  const kunde = gelesen.stripe.customerId;
  if (!kunde) return { ergebnis: null, stripeFehler: false, aktivierung: null };
  const vorhanden = await stripeAbgleich.ergebnisSeit(kunde, abWann);
  if (vorhanden) return vorhanden;
  const stand = auftrag.gelesen ?? (await abosLesen(auftrag, kunde));
  if (!stand) return { ergebnis: null, stripeFehler: true, aktivierung: null };
  const inzwischenNeuer = await stripeAbgleich.ergebnisSeit(kunde, stand.gelesenAm);
  if (inzwischenNeuer) return inzwischenNeuer;
  const ergebnis = await standAnwenden(auftrag, stand.abos, gelesen);
  if (!provisionWiederholen(ergebnis.aktivierung?.provisioned)) await stripeAbgleich.erledige(kunde, { gelesenAm: stand.gelesenAm, ergebnis });
  return ergebnis;
}

export async function aboAbgleichen(auftrag: AbgleichAbhaengigkeiten): Promise<AbgleichErgebnis> {
  const { store } = auftrag.deps;
  const abWann = auftrag.gelesen?.gelesenAm ?? auftrag.seit ?? (await store.stripeAbgleich.uhr());
  return nacheinanderJeSchluessel(store, `abgleich:${auftrag.tenant}`, () => abgleichen(auftrag, abWann));
}
