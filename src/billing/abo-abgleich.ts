import { z } from "zod";
import { activatePaidTenant, profileAuditDetail } from "./activation.ts";
import { provisionAuditDetail } from "./provision-outcome.ts";
import { bindPaymentMethodOnTenant } from "./card-setup.ts";
import { attemptCancellationMailConfirm } from "./cancellation-mail.ts";
import { attemptContractEndCleanup } from "./contract-end-cleanup.ts";
import { ABGLEICH_ERGEBNIS, KUNDENZUSTAND, kundenzustandAus, type Kundenzustand } from "./kundenzustand.ts";
import { priceIdForPlan } from "./subscribe.ts";
import { hasCardOnFile } from "../self-service.js";
import { makeKeyedChainMutex } from "../chain-mutex.ts";
import { CATALOG_SLUGS } from "../begriffe/plans.ts";
import { jetztDatum } from "../utils/zeitquelle.ts";
import { zaehleAboKonflikt } from "../utils/betriebsmessung.ts";

type ActivationArgs = Parameters<typeof activatePaidTenant>[0];
type CleanupArgs = Parameters<typeof attemptContractEndCleanup>[0];
type MailStore = Parameters<typeof attemptCancellationMailConfirm>[0]["store"];
type CardStore = Parameters<typeof bindPaymentMethodOnTenant>[0];
type Aktivierung = Awaited<ReturnType<typeof activatePaidTenant>>;

interface Register {
  mitSchluessel: <T>(key: string, fn: () => Promise<T>) => Promise<T>;
}

interface AboPatch {
  zustand: string;
  subscriptionId: string | null;
  planSlug?: string;
  currentPeriodStart?: number;
  currentPeriodEnd?: number;
  endetAm?: number | null;
  cancelAtPeriodEnd?: boolean;
}

interface Gelesen {
  abo: {
    subscriptionId?: string | null | undefined;
    zustand?: string | null | undefined;
    endetAm?: number | null | undefined;
    cancelAtPeriodEnd?: boolean | undefined;
  };
  stripe: { customerId?: string | null | undefined; paymentMethodId?: string | null | undefined };
}

type Store = {
  aboGelesen: (tenant: string) => Promise<Gelesen>;
  ensureTenant: (tenant: string) => Promise<boolean>;
  setTenantSubscription: (tenant: string, patch: AboPatch) => unknown;
  setSuspendedAtIfAbsent: (tenant: string) => Promise<unknown>;
  drainFlushes?: (() => Promise<unknown>) | undefined;
  stripeEreignisRegister?: Register | null | undefined;
} & ActivationArgs["store"] &
  CardStore &
  MailStore &
  CleanupArgs["store"];

interface Billing {
  listCustomerSubscriptions: (customerId: string) => Promise<unknown[]>;
  retrievePaymentMethodType: (paymentMethodId: string) => Promise<string | null>;
}

type Audit = (action: string, req: unknown, detail: string) => unknown;

export interface AbgleichAbhaengigkeiten {
  tenant: string;
  deps: {
    store: Store;
    billing: NonNullable<Billing>;
    config: { billing: Record<"stripeStarterPriceId" | "stripeBusinessPriceId", string>; server: { publicUrl: string } };
    mailer?: Parameters<typeof attemptCancellationMailConfirm>[0]["mailer"];
    accounts: ActivationArgs["accounts"] & Parameters<typeof attemptCancellationMailConfirm>[0]["accounts"];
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

const FUNKTION = z.instanceof(Function);
const imProzess: <T>(key: string, fn: () => Promise<T>) => Promise<T> = makeKeyedChainMutex();

function tarifZuPreis(config: AbgleichAbhaengigkeiten["deps"]["config"]): Record<string, string> {
  const tarife: Record<string, string> = {};
  for (const slug of CATALOG_SLUGS) {
    const preis = priceIdForPlan(slug, config);
    if (preis) tarife[slug] = preis;
  }
  return tarife;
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
    if (zustand.planSlug) patch.planSlug = zustand.planSlug;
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
  try {
    await attemptContractEndCleanup({ store, numberProvisioner, nummernFreigabe, auditStore, tenantId: tenant, sipRegistrar });
  } catch (fehler) {
    const grund = fehler instanceof Error ? fehler.message : String(fehler);
    console.error(`[contract-end] Aufraeumen fehlgeschlagen tenant=${tenant}: ${grund}`);
  }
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

async function beendetAnwenden(auftrag: AbgleichAbhaengigkeiten, zustand: Kundenzustand, gelesen: Gelesen): Promise<AbgleichErgebnis> {
  const { tenant, deps } = auftrag;
  const vorher = gelesen.abo;
  if (zustand.aboKennung !== vorher.subscriptionId) {
    console.error(`[abo-abgleich] ${ABGLEICH_ERGEBNIS.WEISS_NICHT} tenant=${tenant} abos=${zustand.kennungen.join(",")}`);
    return { ergebnis: ABGLEICH_ERGEBNIS.WEISS_NICHT, stripeFehler: false, aktivierung: null };
  }
  if (vorher.zustand !== KUNDENZUSTAND.BEENDET) await sperren(auftrag);
  await kopieSchreiben(auftrag, zustand);
  await nummerFreigeben(auftrag);
  await deps.store.drainFlushes?.();
  return { ergebnis: zustand.ergebnis, stripeFehler: false, aktivierung: null };
}

async function kuendigungBestaetigen({ tenant, deps }: AbgleichAbhaengigkeiten, sprache: Kundenzustand["sprache"]): Promise<void> {
  const { store, mailer, accounts, config, auditStore } = deps;
  try {
    await store.setCancellationMailPending(tenant, { pending: true, receivedAt: jetztDatum().toISOString(), sprache });
    await attemptCancellationMailConfirm({ store, mailer, accounts, config, auditStore, tenantId: tenant });
  } catch (fehler) {
    const art = fehler instanceof Error ? fehler.name : typeof fehler;
    console.error(`[cancellation-mail] Ausloesen fehlgeschlagen tenant=${tenant}: ${art}`);
  }
}

async function laufendAnwenden(auftrag: AbgleichAbhaengigkeiten, zustand: Kundenzustand, gelesen: Gelesen): Promise<AbgleichErgebnis> {
  const { deps } = auftrag;
  const davor = gelesen.abo;
  const { zustand: vorher } = davor;
  const warVorgemerkt = davor.cancelAtPeriodEnd === true || davor.endetAm != null;
  await kopieSchreiben(auftrag, zustand);
  if (zustand.kuendigungVorgemerkt && !warVorgemerkt) {
    await kuendigungBestaetigen(auftrag, zustand.sprache);
  }
  if (vorher === KUNDENZUSTAND.BEENDET) await vermerkLoeschen(auftrag);
  await zahlungsartBinden(auftrag, zustand, gelesen);
  const aktivierung = zustand.ergebnis === KUNDENZUSTAND.AKTIV ? await aktivieren(auftrag) : null;
  await deps.store.drainFlushes?.();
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

async function abgleichen(auftrag: AbgleichAbhaengigkeiten): Promise<AbgleichErgebnis> {
  const { tenant, deps } = auftrag;
  const { store, billing, config } = deps;
  if (!(await store.ensureTenant(tenant))) throw new Error(`Kunde ${tenant} nicht in der Datenbank lesbar`);
  const gelesen = await store.aboGelesen(tenant);
  const kunde = gelesen.stripe.customerId;
  if (!kunde) return { ergebnis: null, stripeFehler: false, aktivierung: null };
  let abos: unknown[];
  try {
    abos = await billing.listCustomerSubscriptions(kunde);
  } catch (fehler) {
    const grund = fehler instanceof Error ? fehler.message : String(fehler);
    console.error(`[abo-abgleich] Stripe nicht erreichbar tenant=${tenant}: ${grund}`);
    return { ergebnis: null, stripeFehler: true, aktivierung: null };
  }
  const zustand = kundenzustandAus(abos, {
    tarifZuPreis: tarifZuPreis(config),
    kennungInKopie: gelesen.abo.subscriptionId,
  });
  if (zustand.ergebnis === ABGLEICH_ERGEBNIS.WEISS_NICHT || zustand.ergebnis === ABGLEICH_ERGEBNIS.ZWEI_LAUFENDE) {
    if (zustand.ergebnis === ABGLEICH_ERGEBNIS.ZWEI_LAUFENDE) zaehleAboKonflikt();
    console.error(`[abo-abgleich] ${zustand.ergebnis} tenant=${tenant} abos=${zustand.kennungen.join(",")}`);
    return { ergebnis: zustand.ergebnis, stripeFehler: false, aktivierung: null };
  }
  return anwenden(auftrag, zustand, gelesen);
}

export function aboAbgleichen(auftrag: AbgleichAbhaengigkeiten): Promise<AbgleichErgebnis> {
  const schluessel = `abgleich:${auftrag.tenant}`;
  const register = auftrag.deps.store.stripeEreignisRegister;
  return imProzess(schluessel, async () => {
    if (!register || !FUNKTION.safeParse(register.mitSchluessel).success) return abgleichen(auftrag);
    return register.mitSchluessel(schluessel, () => abgleichen(auftrag));
  });
}
