import { z } from "zod";
import { MS_PER_SECOND } from "../utils/timer.ts";
import { fehler, ok, type Ergebnis } from "../utils/ergebnis.ts";
import { jetztMs } from "../utils/zeitquelle.ts";
import { KUNDENZUSTAND, kundenzustandAus, type Kundenzustand } from "./kundenzustand.ts";
import { tarifZuPreis } from "./subscribe.ts";

const ABO_NICHT_EINDEUTIG = "subscription_unclear";
const KEIN_KUNDE = "no_customer";
const KEIN_ABO = "no_subscription";

const STATUS_NIE_GEKAUFT = "incomplete";
const GEZEIGTE_RECHNUNGEN: ReadonlySet<string> = new Set(["paid", "open", "uncollectible"]);

const STATUS = z.object({ status: z.string() });
const ZAHLUNGSMITTEL = z.object({ id: z.string(), type: z.string() }).passthrough();
const MIT_LETZTEN_VIER = z.object({ last4: z.string() });
const PHASE = z.object({ start_date: z.number(), items: z.array(z.object({ price: z.string() })).min(1) }).passthrough();
const ZEITPLAN = z.object({ id: z.string(), phases: z.array(PHASE) }).passthrough();
const PREIS = z.object({ unit_amount: z.number().int(), currency: z.string() });
const POSTEN = z.object({ price: PREIS, current_period_start: z.number() });
const ABO_EINZELN = z.object({
  items: z.object({ data: z.tuple([POSTEN]).rest(POSTEN) }),
  schedule: ZEITPLAN.nullable(),
  cancel_at_period_end: z.boolean(),
  pending_update: z.object({}).passthrough().nullable(),
  latest_invoice: z.string().nullable(),
  automatic_tax: z.object({ enabled: z.boolean() }),
  metadata: z.record(z.string(), z.string()),
  default_payment_method: ZAHLUNGSMITTEL.nullable(),
  customer: z.object({ invoice_settings: z.object({ default_payment_method: ZAHLUNGSMITTEL.nullable() }) }),
});
const RECHNUNG = z.object({
  id: z.string(),
  created: z.number(),
  total: z.number().int(),
  amount_remaining: z.number().int(),
  currency: z.string(),
  status: z.string(),
  invoice_pdf: z.string().nullish(),
  parent: z.object({ subscription_details: z.object({ subscription: z.string() }).nullish() }).nullish(),
});
const RECHNUNGEN = z.array(RECHNUNG);
const VORSCHAU = z.object({ amount_due: z.number().int(), currency: z.string() });

type AboEinzeln = z.infer<typeof ABO_EINZELN>;
export type Rechnung = z.infer<typeof RECHNUNG>;
type Tarife = Readonly<Record<string, string>>;
type Config = Parameters<typeof tarifZuPreis>[0];

export interface AboLeser {
  listCustomerSubscriptions: (customerId: string) => Promise<unknown[]>;
  retrieveSubscriptionDetails: (subscriptionId: string) => Promise<unknown>;
  listCustomerInvoices: (
    customerId: string,
    nur?: { subscription: string; status: "open" },
  ) => Promise<unknown>;
  previewNextInvoice: (quelle: { subscription: string } | { schedule: string }) => Promise<unknown>;
  previewPlanChange: (wechsel: { abo: string; posten: string; preis: string; prorationDate: number }) => Promise<unknown>;
}

interface Auftrag {
  billing: AboLeser;
  config: Config;
  customerId: string | null | undefined;
}

export type LaufenderStand = Kundenzustand & { aboKennung: string };

export interface LaufendesAbo {
  stand: LaufenderStand;
  abo: AboEinzeln;
}

interface Betrag {
  amountCents: number;
  currency: string;
}

export interface AboStand {
  subscription: null | {
    planSlug: string | null;
    zustand: Kundenzustand["ergebnis"];
    priceCents: number;
    currency: string;
    currentPeriodEnd: number | null;
    cancelAt: number | null;
    scheduledChange: null | { planSlug: string; at: number };
    nextCharge: null | (Betrag & { at: number });
  };
  paymentMethod: null | { id: string; type: string; last4: string | null };
  invoices: (Betrag & { createdAt: number; status: string; pdfUrl: string | null; dueCents: number | null })[];
}

export async function laufenderStand({
  billing,
  config,
  customerId,
}: {
  billing: Pick<AboLeser, "listCustomerSubscriptions">;
  config: Config;
  customerId: string;
}): Promise<Ergebnis<LaufenderStand | null>> {
  const alle = await billing.listCustomerSubscriptions(customerId);
  const gekauft = alle.filter((abo) => STATUS.safeParse(abo).data?.status !== STATUS_NIE_GEKAUFT);
  if (gekauft.length === 0) return ok(null);
  const stand = kundenzustandAus(gekauft, { tarifZuPreis: tarifZuPreis(config), kennungInKopie: null });
  if (stand.ergebnis === KUNDENZUSTAND.BEENDET) return ok(null);
  const { aboKennung } = stand;
  return aboKennung ? ok({ ...stand, aboKennung }) : fehler(ABO_NICHT_EINDEUTIG);
}

export async function laufendesAbo(auftrag: Auftrag & { customerId: string }): Promise<Ergebnis<LaufendesAbo | null>> {
  const gelesen = await laufenderStand(auftrag);
  if (!gelesen.ok) return gelesen;
  const stand = gelesen.wert;
  return ok(stand && (await mitEinzelheiten(auftrag.billing, stand)));
}

export async function mitEinzelheiten(
  billing: Pick<AboLeser, "retrieveSubscriptionDetails">,
  stand: LaufenderStand,
): Promise<LaufendesAbo> {
  const abo = ABO_EINZELN.parse(await billing.retrieveSubscriptionDetails(stand.aboKennung));
  return { stand, abo };
}

export async function gebuchtesAbo({ billing, config, customerId }: Auftrag): Promise<Ergebnis<LaufendesAbo & { kunde: string }>> {
  if (!customerId) return fehler(KEIN_KUNDE);
  const gelesen = await laufendesAbo({ billing, config, customerId });
  if (!gelesen.ok) return gelesen;
  return gelesen.wert ? ok({ ...gelesen.wert, kunde: customerId }) : fehler(KEIN_ABO);
}

export function vorgemerkterWechsel(
  { stand, abo }: LaufendesAbo,
  tarife: Tarife,
): Ergebnis<NonNullable<AboStand["subscription"]>["scheduledChange"]> {
  const jetzt = jetztMs() / MS_PER_SECOND;
  for (const phase of abo.schedule?.phases ?? []) {
    if (phase.start_date <= jetzt) continue;
    const preis = phase.items[0]?.price;
    const planSlug = Object.keys(tarife).find((tarif) => tarife[tarif] === preis);
    if (!planSlug) return fehler(ABO_NICHT_EINDEUTIG);
    if (planSlug !== stand.planSlug) return ok({ planSlug, at: phase.start_date });
  }
  return ok(null);
}

export function endetMitDerPeriode({ endetAm, currentPeriodEnd }: Kundenzustand): boolean {
  return endetAm !== null && currentPeriodEnd !== null && endetAm <= currentPeriodEnd;
}

async function naechsteAbbuchung(billing: AboLeser, { stand, abo }: LaufendesAbo) {
  const { currentPeriodEnd } = stand;
  if (stand.ergebnis !== KUNDENZUSTAND.AKTIV || currentPeriodEnd === null) return null;
  if (endetMitDerPeriode(stand)) return null;
  const quelle = abo.schedule ? { schedule: abo.schedule.id } : { subscription: stand.aboKennung };
  const vorschau = VORSCHAU.parse(await billing.previewNextInvoice(quelle));
  return { amountCents: vorschau.amount_due, currency: vorschau.currency, at: currentPeriodEnd };
}

function zahlungsmittelVon({ default_payment_method, customer }: AboEinzeln): AboStand["paymentMethod"] {
  const mittel = default_payment_method ?? customer.invoice_settings.default_payment_method;
  if (!mittel) return null;
  const angaben = MIT_LETZTEN_VIER.safeParse(mittel[mittel.type]);
  return { id: mittel.id, type: mittel.type, last4: angaben.success ? angaben.data.last4 : null };
}

export function unbezahlteWechselrechnung({ abo }: LaufendesAbo): string | null {
  return abo.pending_update ? abo.latest_invoice : null;
}

function bezahltEinNeuesMittel(rechnung: Rechnung, laufend: LaufendesAbo | null): boolean {
  if (laufend?.stand.ergebnis !== KUNDENZUSTAND.ZAHLUNG_OFFEN || rechnung.status !== "open") return false;
  const gehoertZumAbo = rechnung.parent?.subscription_details?.subscription === laufend.stand.aboKennung;
  return gehoertZumAbo && rechnung.id !== unbezahlteWechselrechnung(laufend);
}

export async function faelligeRechnungen(
  billing: Pick<AboLeser, "listCustomerInvoices">,
  customerId: string,
  laufend: LaufendesAbo,
): Promise<Rechnung[]> {
  if (laufend.stand.ergebnis !== KUNDENZUSTAND.ZAHLUNG_OFFEN) return [];
  const nur = { subscription: laufend.stand.aboKennung, status: "open" } as const;
  const offene = RECHNUNGEN.parse(await billing.listCustomerInvoices(customerId, nur));
  return offene.filter((rechnung) => bezahltEinNeuesMittel(rechnung, laufend));
}

async function rechnungenVon(
  billing: AboLeser,
  customerId: string,
  laufend: LaufendesAbo | null,
): Promise<AboStand["invoices"]> {
  const rechnungen = RECHNUNGEN.parse(await billing.listCustomerInvoices(customerId));
  return rechnungen
    .filter((rechnung) => GEZEIGTE_RECHNUNGEN.has(rechnung.status))
    .map((rechnung) => ({
      createdAt: rechnung.created,
      amountCents: rechnung.total,
      currency: rechnung.currency,
      status: rechnung.status,
      pdfUrl: rechnung.invoice_pdf ?? null,
      dueCents: bezahltEinNeuesMittel(rechnung, laufend) ? rechnung.amount_remaining : null,
    }));
}

export async function aboStandFuer(auftrag: Auftrag): Promise<Ergebnis<AboStand>> {
  const { billing, config, customerId } = auftrag;
  if (!customerId) return ok({ subscription: null, paymentMethod: null, invoices: [] });
  const gelesen = await laufendesAbo({ billing, config, customerId });
  if (!gelesen.ok) return gelesen;
  const laufend = gelesen.wert;
  if (!laufend) return ok({ subscription: null, paymentMethod: null, invoices: await rechnungenVon(billing, customerId, null) });
  const wechsel = vorgemerkterWechsel(laufend, tarifZuPreis(config));
  if (!wechsel.ok) return wechsel;
  const { stand, abo } = laufend;
  const [{ price: preis }] = abo.items.data;
  const [nextCharge, invoices] = await Promise.all([
    naechsteAbbuchung(billing, laufend),
    rechnungenVon(billing, customerId, laufend),
  ]);
  return ok({
    subscription: {
      planSlug: stand.planSlug,
      zustand: stand.ergebnis,
      priceCents: preis.unit_amount,
      currency: preis.currency,
      currentPeriodEnd: stand.currentPeriodEnd,
      cancelAt: stand.endetAm,
      scheduledChange: wechsel.wert,
      nextCharge,
    },
    paymentMethod: zahlungsmittelVon(abo),
    invoices,
  });
}
