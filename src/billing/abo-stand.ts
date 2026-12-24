import { z } from "zod";
import { MS_PER_SECOND } from "../utils/timer.ts";
import { fehler, ok, type Ergebnis } from "../utils/ergebnis.ts";
import { jetztMs } from "../utils/zeitquelle.ts";
import { KUNDENZUSTAND, kundenzustandAus, type Kundenzustand } from "./kundenzustand.ts";
import { tarifZuPreis } from "./subscribe.ts";

const ABO_NICHT_EINDEUTIG = "subscription_unclear";

const STATUS_NIE_GEKAUFT = "incomplete";
const GEZEIGTE_RECHNUNGEN: ReadonlySet<string> = new Set(["paid", "open", "uncollectible"]);

const STATUS = z.object({ status: z.string() });
const ZAHLUNGSMITTEL = z.object({ type: z.string() }).passthrough();
const MIT_LETZTEN_VIER = z.object({ last4: z.string() });
const PHASE = z.object({ start_date: z.number(), items: z.array(z.object({ price: z.string() })).min(1) });
const ZEITPLAN = z.object({ id: z.string(), phases: z.array(PHASE) });
const PREIS = z.object({ unit_amount: z.number().int(), currency: z.string() });
const POSTEN = z.object({ price: PREIS });
const ABO_EINZELN = z.object({
  items: z.object({ data: z.tuple([POSTEN]).rest(POSTEN) }),
  schedule: ZEITPLAN.nullable(),
  cancel_at_period_end: z.boolean(),
  pending_update: z.object({}).passthrough().nullable(),
  latest_invoice: z.string().nullable(),
  default_payment_method: ZAHLUNGSMITTEL.nullable(),
  customer: z.object({ invoice_settings: z.object({ default_payment_method: ZAHLUNGSMITTEL.nullable() }) }),
});
const RECHNUNG = z.object({
  created: z.number(),
  total: z.number().int(),
  currency: z.string(),
  status: z.string(),
  invoice_pdf: z.string().nullish(),
});
const RECHNUNGEN = z.array(RECHNUNG);
const VORSCHAU = z.object({ amount_due: z.number().int(), currency: z.string() });

type AboEinzeln = z.infer<typeof ABO_EINZELN>;
type Tarife = Readonly<Record<string, string>>;
type Config = Parameters<typeof tarifZuPreis>[0];

export interface AboLeser {
  listCustomerSubscriptions: (customerId: string) => Promise<unknown[]>;
  retrieveSubscriptionDetails: (subscriptionId: string) => Promise<unknown>;
  listCustomerInvoices: (customerId: string) => Promise<unknown>;
  previewNextInvoice: (quelle: { subscription: string } | { schedule: string }) => Promise<unknown>;
}

interface Auftrag {
  billing: AboLeser;
  config: Config;
  customerId: string | null | undefined;
}

export interface LaufendesAbo {
  stand: Kundenzustand & { aboKennung: string };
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
  paymentMethod: null | { type: string; last4: string | null };
  invoices: (Betrag & { createdAt: number; status: string; pdfUrl: string | null })[];
}

export async function laufendesAbo({
  billing,
  config,
  customerId,
}: Auftrag & { customerId: string }): Promise<Ergebnis<LaufendesAbo | null>> {
  const alle = await billing.listCustomerSubscriptions(customerId);
  const gekauft = alle.filter((abo) => STATUS.safeParse(abo).data?.status !== STATUS_NIE_GEKAUFT);
  if (gekauft.length === 0) return ok(null);
  const stand = kundenzustandAus(gekauft, { tarifZuPreis: tarifZuPreis(config), kennungInKopie: null });
  if (stand.ergebnis === KUNDENZUSTAND.BEENDET) return ok(null);
  const { aboKennung } = stand;
  if (!aboKennung) return fehler(ABO_NICHT_EINDEUTIG);
  const abo = ABO_EINZELN.parse(await billing.retrieveSubscriptionDetails(aboKennung));
  return ok({ stand: { ...stand, aboKennung }, abo });
}

function vorgemerkterWechsel(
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
  return { type: mittel.type, last4: angaben.success ? angaben.data.last4 : null };
}

async function rechnungenVon(billing: AboLeser, customerId: string): Promise<AboStand["invoices"]> {
  const rechnungen = RECHNUNGEN.parse(await billing.listCustomerInvoices(customerId));
  return rechnungen
    .filter((rechnung) => GEZEIGTE_RECHNUNGEN.has(rechnung.status))
    .map((rechnung) => ({
      createdAt: rechnung.created,
      amountCents: rechnung.total,
      currency: rechnung.currency,
      status: rechnung.status,
      pdfUrl: rechnung.invoice_pdf ?? null,
    }));
}

export async function aboStandFuer(auftrag: Auftrag): Promise<Ergebnis<AboStand>> {
  const { billing, config, customerId } = auftrag;
  if (!customerId) return ok({ subscription: null, paymentMethod: null, invoices: [] });
  const gelesen = await laufendesAbo({ billing, config, customerId });
  if (!gelesen.ok) return gelesen;
  const laufend = gelesen.wert;
  if (!laufend) return ok({ subscription: null, paymentMethod: null, invoices: await rechnungenVon(billing, customerId) });
  const wechsel = vorgemerkterWechsel(laufend, tarifZuPreis(config));
  if (!wechsel.ok) return wechsel;
  const { stand, abo } = laufend;
  const [{ price: preis }] = abo.items.data;
  const [nextCharge, invoices] = await Promise.all([
    naechsteAbbuchung(billing, laufend),
    rechnungenVon(billing, customerId),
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
