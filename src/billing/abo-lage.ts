import { z } from "zod";
import { fehler, ok, type Ergebnis } from "../utils/eingang.ts";
import { KUNDENZUSTAND, kundenzustandAus, laeuftEinAbo, type Kundenzustand } from "./kundenzustand.ts";

const ABO_NICHT_EINDEUTIG = "subscription_unclear";

const STATUS_NIE_GEKAUFT = "incomplete";
const STATUS_BEENDET = "canceled";
const STATUS_TESTPHASE = "trialing";
const TESTENDE_OHNE_RECHNUNG: ReadonlySet<string> = new Set(["pause", "cancel"]);
const GEZEIGTE_RECHNUNGEN: ReadonlySet<string> = new Set(["paid", "open", "uncollectible"]);

const STATUS = z.object({ status: z.string() });
const ZAHLUNGSMITTEL = z.object({ id: z.string(), type: z.string() }).passthrough();
const MIT_LETZTEN_VIER = z.object({ last4: z.string() });
const PHASE = z.object({ start_date: z.number(), items: z.array(z.object({ price: z.string() })).min(1) }).passthrough();
const ZEITPLAN = z.object({ id: z.string(), phases: z.array(PHASE) }).passthrough();
const PREIS = z.object({ id: z.string(), unit_amount: z.number().int(), currency: z.string(), product: z.string() });
const POSTEN = z.object({ price: PREIS, current_period_start: z.number() });
const ABO_EINZELN = z.object({
  status: z.string(),
  trial_settings: z.object({ end_behavior: z.object({ missing_payment_method: z.string() }) }).nullish(),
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
type Tarife = ReadonlyMap<string, string>;

export type LaufenderStand = Kundenzustand & { aboKennung: string };

export interface LaufendesAbo {
  stand: LaufenderStand;
  abo: AboEinzeln;
}

interface Betrag {
  amountCents: number;
  currency: string;
}

interface Wechsel {
  planSlug: string;
  at: number;
}

export type Vorschauquelle = { subscription: string } | { schedule: string };

export interface AboStand {
  subscription: null | {
    planSlug: string | null;
    zustand: Kundenzustand["ergebnis"];
    priceCents: number;
    currency: string;
    currentPeriodEnd: number | null;
    cancelAt: number | null;
    scheduledChange: null | Wechsel;
    nextCharge: null | (Betrag & { at: number });
  };
  paymentMethod: null | { id: string; type: string; last4: string | null };
  invoices: (Betrag & { createdAt: number; status: string; pdfUrl: string | null; dueCents: number | null })[];
}

const statusVon = (abo: unknown): string | undefined => STATUS.safeParse(abo).data?.status;

const gekaufteAus = (abos: readonly unknown[]): unknown[] => abos.filter((abo) => statusVon(abo) !== STATUS_NIE_GEKAUFT);

export function aboBeendetAus(abos: readonly unknown[]): boolean {
  return abos.some((abo) => statusVon(abo) === STATUS_BEENDET) && !laeuftEinAbo(gekaufteAus(abos));
}

export function laufenderStandAus(abos: readonly unknown[], tarife: Tarife): Ergebnis<LaufenderStand | null> {
  const gekauft = gekaufteAus(abos);
  if (gekauft.length === 0) return ok(null);
  const stand = kundenzustandAus(gekauft, { tarifZuPreis: tarife, kennungInKopie: null });
  if (stand.ergebnis === KUNDENZUSTAND.BEENDET) return ok(null);
  const { aboKennung } = stand;
  return aboKennung ? ok({ ...stand, aboKennung }) : fehler(ABO_NICHT_EINDEUTIG);
}

export function laufendesAboAus(stand: LaufenderStand, einzelheiten: unknown): LaufendesAbo {
  return { stand, abo: ABO_EINZELN.parse(einzelheiten) };
}

export function vorgemerkterWechsel({ stand, abo }: LaufendesAbo, tarife: Tarife, jetzt: number): Ergebnis<Wechsel | null> {
  for (const phase of abo.schedule?.phases ?? []) {
    if (phase.start_date <= jetzt) continue;
    const preis = phase.items[0]?.price;
    const planSlug = preis && tarife.get(preis);
    if (!planSlug) return fehler(ABO_NICHT_EINDEUTIG);
    if (planSlug !== stand.planSlug) return ok({ planSlug, at: phase.start_date });
  }
  return ok(null);
}

export function endetMitDerPeriode({ endetAm, currentPeriodEnd }: Kundenzustand): boolean {
  return endetAm !== null && currentPeriodEnd !== null && endetAm <= currentPeriodEnd;
}

function testphaseEndetOhneRechnung(abo: AboEinzeln): boolean {
  if (abo.status !== STATUS_TESTPHASE || zahlungsmittelVon(abo) || !abo.trial_settings) return false;
  return TESTENDE_OHNE_RECHNUNG.has(abo.trial_settings.end_behavior.missing_payment_method);
}

function vorschauquelle({ stand, abo }: LaufendesAbo): Vorschauquelle | null {
  if (stand.ergebnis !== KUNDENZUSTAND.AKTIV || stand.currentPeriodEnd === null) return null;
  if (endetMitDerPeriode(stand) || testphaseEndetOhneRechnung(abo)) return null;
  return abo.schedule ? { schedule: abo.schedule.id } : { subscription: stand.aboKennung };
}

export function abbuchungsplan({
  laufend,
  tarife,
  jetzt,
}: {
  laufend: LaufendesAbo;
  tarife: Tarife;
  jetzt: number;
}): Ergebnis<{ wechsel: Wechsel | null; quelle: Vorschauquelle | null }> {
  const wechsel = vorgemerkterWechsel(laufend, tarife, jetzt);
  return wechsel.ok ? ok({ wechsel: wechsel.wert, quelle: vorschauquelle(laufend) }) : wechsel;
}

export function zahlungsmittelVon({ default_payment_method, customer }: AboEinzeln): AboStand["paymentMethod"] {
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

export function faelligeAus(rechnungen: unknown, laufend: LaufendesAbo): Rechnung[] {
  return RECHNUNGEN.parse(rechnungen).filter((rechnung) => bezahltEinNeuesMittel(rechnung, laufend));
}

function gezeigteRechnungen(rechnungen: unknown, laufend: LaufendesAbo | null): AboStand["invoices"] {
  return RECHNUNGEN.parse(rechnungen)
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

function naechsteAbbuchung(vorschau: unknown, at: number | null) {
  if (vorschau === null || at === null) return null;
  const { amount_due: amountCents, currency } = VORSCHAU.parse(vorschau);
  return { amountCents, currency, at };
}

function gezeigtesAbo({ stand, abo }: LaufendesAbo, wechsel: Wechsel | null, vorschau: unknown): AboStand["subscription"] {
  const [{ price: preis }] = abo.items.data;
  return {
    planSlug: stand.planSlug,
    zustand: stand.ergebnis,
    priceCents: preis.unit_amount,
    currency: preis.currency,
    currentPeriodEnd: stand.currentPeriodEnd,
    cancelAt: stand.endetAm,
    scheduledChange: wechsel,
    nextCharge: naechsteAbbuchung(vorschau, stand.currentPeriodEnd),
  };
}

export function aboStandAus({
  laufend,
  wechsel,
  vorschau,
  rechnungen,
}: {
  laufend: LaufendesAbo | null;
  wechsel: Wechsel | null;
  vorschau: unknown;
  rechnungen: unknown;
}): AboStand {
  return {
    subscription: laufend && gezeigtesAbo(laufend, wechsel, vorschau),
    paymentMethod: laufend && zahlungsmittelVon(laufend.abo),
    invoices: gezeigteRechnungen(rechnungen, laufend),
  };
}
