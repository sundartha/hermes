import { z } from "zod";
import { KUNDENZUSTAND, normCountry } from "../begriffe/eingang.ts";
import { kaufbetraegeAus, monatCentsAus, type Kaufbetraege } from "./abo-preis.ts";
import { paymentMethodIdOf, paymentMethodTypeOf, periodFieldsOf } from "./webhook.ts";

export { KUNDENZUSTAND };

export const ABGLEICH_ERGEBNIS = Object.freeze({
  WEISS_NICHT: "weiss_nicht",
  ZWEI_LAUFENDE: "zwei_laufende",
});

type Zustand = Exclude<(typeof KUNDENZUSTAND)[keyof typeof KUNDENZUSTAND], typeof KUNDENZUSTAND.OHNE_ABO>;

const ZUSTAND_JE_STATUS: Readonly<Record<string, Zustand>> = Object.freeze({
  active: KUNDENZUSTAND.AKTIV,
  trialing: KUNDENZUSTAND.AKTIV,
  past_due: KUNDENZUSTAND.ZAHLUNG_OFFEN,
  unpaid: KUNDENZUSTAND.ZAHLUNG_OFFEN,
  incomplete: KUNDENZUSTAND.ZAHLUNG_OFFEN,
  paused: KUNDENZUSTAND.ZAHLUNG_OFFEN,
  canceled: KUNDENZUSTAND.BEENDET,
  incomplete_expired: KUNDENZUSTAND.BEENDET,
});

const ZEITPUNKT = z.number().nullish().catch(null);
const WAHRHEITSWERT = z.boolean().nullish().catch(null);
const TEXT_ODER_LEER = z.string().nullish().catch(null);
const TEXTFASSUNG = z.object({ sprache: TEXT_ODER_LEER, widerruf_beginn_text: TEXT_ODER_LEER }).passthrough();
const METADATEN = TEXTFASSUNG.nullish().catch(null);
const GANZE_ZAHL = z.number().int();
const BETRAG = GANZE_ZAHL.nullish().catch(null);
const PREIS = z.object({ id: z.string(), unit_amount: BETRAG });
const PREIS_ODER_LEER = PREIS.nullish().catch(null);
const POSTEN = z.object({ id: TEXT_ODER_LEER, price: PREIS_ODER_LEER }).passthrough();
const POSTEN_LISTE = z.object({ data: z.array(POSTEN) });
const POSTEN_ODER_LEER = POSTEN_LISTE.nullish().catch(null);
const RECHNUNG_ALS_OBJEKT = z.object({ id: z.string().min(1) }).passthrough();
const RECHNUNG_ODER_LEER = z.union([z.string().min(1), RECHNUNG_ALS_OBJEKT]).nullish();
const RECHNUNG = RECHNUNG_ODER_LEER.catch(null);
const RABATT = z.object({ end: z.number().nullable() });
const RABATTE = z.array(RABATT).nullish().catch(null);
const KUNDE_MIT_ADRESSE = z.object({ address: z.object({ country: z.string() }).passthrough() }).passthrough();
const KUNDE = z.union([z.string(), KUNDE_MIT_ADRESSE]).nullish().catch(null);
const STRIPE_ABO = z
  .object({
    id: z.string().min(1),
    status: z.string(),
    cancel_at_period_end: WAHRHEITSWERT,
    cancel_at: ZEITPUNKT,
    ended_at: ZEITPUNKT,
    canceled_at: ZEITPUNKT,
    created: ZEITPUNKT,
    start_date: ZEITPUNKT,
    items: POSTEN_ODER_LEER,
    metadata: METADATEN,
    latest_invoice: RECHNUNG,
    discounts: RABATTE,
    customer: KUNDE,
    schedule: TEXT_ODER_LEER,
  })
  .passthrough();

type StripeAbo = z.infer<typeof STRIPE_ABO>;

export interface Kundenzustand {
  ergebnis: Zustand | (typeof ABGLEICH_ERGEBNIS)[keyof typeof ABGLEICH_ERGEBNIS];
  aboKennung: string | null;
  postenKennung: string | null;
  planSlug: string | null;
  preisKennung: string | null;
  preisCents: number | null;
  monatCents: number | null;
  rabattEnden: (number | null)[];
  currentPeriodStart: number | null;
  currentPeriodEnd: number | null;
  endetAm: number | null;
  beendetAm: number | null;
  gekuendigtAm: number | null;
  kuendigungVorgemerkt: boolean;
  abgeschlossenAm: number | null;
  sprache: "de" | "en";
  paymentMethodId: string | null;
  paymentMethodType: string | null;
  rechnungKennung: string | null;
  kaufbetraege: Kaufbetraege | null;
  rechnungsland: string | null;
  zeitplanKennung: string | null;
  kennungen: string[];
}

interface Optionen {
  tarifZuPreis: ReadonlyMap<string, string>;
  kennungInKopie: string | null | undefined;
}

const ohneAntwort = (ergebnis: Kundenzustand["ergebnis"], kennungen: string[] = []): Kundenzustand => ({
  ergebnis,
  aboKennung: null,
  postenKennung: null,
  planSlug: null,
  preisKennung: null,
  preisCents: null,
  monatCents: null,
  rabattEnden: [],
  currentPeriodStart: null,
  currentPeriodEnd: null,
  endetAm: null,
  beendetAm: null,
  gekuendigtAm: null,
  kuendigungVorgemerkt: false,
  abgeschlossenAm: null,
  sprache: "en",
  paymentMethodId: null,
  paymentMethodType: null,
  rechnungKennung: null,
  kaufbetraege: null,
  rechnungsland: null,
  zeitplanKennung: null,
  kennungen,
});

const laeuft = (abo: StripeAbo): boolean => ZUSTAND_JE_STATUS[abo.status] !== KUNDENZUSTAND.BEENDET;

export function laeuftEinAbo(abos: readonly unknown[]): boolean {
  return abos.map((abo) => STRIPE_ABO.parse(abo)).some(laeuft);
}

function preisVon(abo: StripeAbo): z.infer<typeof PREIS_ODER_LEER> {
  const posten = abo.items?.data[0];
  return posten?.price;
}

const preisangaben = (abo: StripeAbo, periodenbeginn: number | null): Pick<Kundenzustand, "preisKennung" | "preisCents" | "monatCents" | "rabattEnden"> => {
  const preis = preisVon(abo);
  const preisCents = preis?.unit_amount ?? null;
  return {
    preisKennung: preis?.id ?? null,
    preisCents,
    monatCents: monatCentsAus(abo.latest_invoice, { listenpreisCents: preisCents, periodenbeginn }),
    rabattEnden: (abo.discounts ?? []).map(({ end }) => end),
  };
};

const rechnungsangaben = ({ latest_invoice: rechnung }: StripeAbo): Pick<Kundenzustand, "rechnungKennung" | "kaufbetraege"> => ({
  rechnungKennung: (typeof rechnung === "string" ? rechnung : rechnung?.id) ?? null,
  kaufbetraege: kaufbetraegeAus(rechnung),
});

function planDesPreises(abo: StripeAbo, tarifZuPreis: Optionen["tarifZuPreis"]): string | null {
  const preis = preisVon(abo)?.id;
  return preis ? (tarifZuPreis.get(preis) ?? null) : null;
}

function endetAmVon(abo: StripeAbo, periodenende: number | null): number | null {
  if (typeof abo.cancel_at === "number") return abo.cancel_at;
  return abo.cancel_at_period_end === true ? periodenende : null;
}

const spracheDesAbos = (abo: StripeAbo): Kundenzustand["sprache"] => {
  const angabe = abo.metadata?.sprache;
  if (angabe === "de" || angabe === "en") return angabe;
  return abo.metadata?.widerruf_beginn_text?.endsWith("-de") ? "de" : "en";
};

function einzigerPosten(abo: StripeAbo): string | null {
  const kennungen = abo.items?.data.map((posten) => posten.id);
  return kennungen?.length === 1 ? (kennungen[0] ?? null) : null;
}

const zeitpunkteDesEndes = (abo: StripeAbo) => ({
  beendetAm: abo.ended_at ?? abo.canceled_at ?? null,
  gekuendigtAm: abo.canceled_at ?? null,
});

const rechnungslandVon = (abo: StripeAbo): string | null =>
  typeof abo.customer === "object" && abo.customer ? normCountry(abo.customer.address.country) : null;

function zusammenstellen(abo: StripeAbo, planSlug: string | null): Kundenzustand {
  const periode = periodFieldsOf(abo);
  const periodenbeginn = periode.currentPeriodStart ?? null;
  const periodenende = periode.currentPeriodEnd ?? null;
  return {
    ergebnis: ZUSTAND_JE_STATUS[abo.status] ?? ABGLEICH_ERGEBNIS.WEISS_NICHT,
    aboKennung: abo.id,
    postenKennung: einzigerPosten(abo),
    planSlug,
    ...preisangaben(abo, periodenbeginn),
    currentPeriodStart: periodenbeginn,
    currentPeriodEnd: periodenende,
    endetAm: endetAmVon(abo, periodenende),
    ...zeitpunkteDesEndes(abo),
    kuendigungVorgemerkt: abo.cancel_at_period_end === true || typeof abo.cancel_at === "number",
    abgeschlossenAm: abo.start_date ?? abo.created ?? null,
    sprache: spracheDesAbos(abo),
    paymentMethodId: paymentMethodIdOf(abo["default_payment_method"]),
    paymentMethodType: paymentMethodTypeOf(abo["default_payment_method"]),
    ...rechnungsangaben(abo),
    rechnungsland: rechnungslandVon(abo),
    zeitplanKennung: abo.schedule ?? null,
    kennungen: [abo.id],
  };
}

const beendetSeit = (abo: StripeAbo): number => abo.ended_at ?? abo.canceled_at ?? abo.created ?? 0;

function beendetesAbo(beendete: StripeAbo[], kennungInKopie: string | null | undefined): StripeAbo | null {
  if (kennungInKopie) return beendete.find((abo) => abo.id === kennungInKopie) ?? null;
  return [...beendete].sort((links, rechts) => beendetSeit(rechts) - beendetSeit(links))[0] ?? null;
}

export function kundenzustandAus(abos: readonly unknown[], { tarifZuPreis, kennungInKopie }: Optionen): Kundenzustand {
  const gelesen = abos.map((abo) => STRIPE_ABO.safeParse(abo));
  const alle = gelesen.flatMap((abo) => (abo.success ? [abo.data] : []));
  if (alle.length === 0 || alle.length !== gelesen.length) return ohneAntwort(ABGLEICH_ERGEBNIS.WEISS_NICHT);
  if (alle.some((abo) => ZUSTAND_JE_STATUS[abo.status] === undefined)) return ohneAntwort(ABGLEICH_ERGEBNIS.WEISS_NICHT);
  const laufende = alle.filter(laeuft);
  if (laufende.length > 1) return ohneAntwort(ABGLEICH_ERGEBNIS.ZWEI_LAUFENDE, laufende.map((abo) => abo.id));
  const laufend = laufende[0];
  if (laufend) {
    const planSlug = planDesPreises(laufend, tarifZuPreis);
    return planSlug ? zusammenstellen(laufend, planSlug) : ohneAntwort(ABGLEICH_ERGEBNIS.WEISS_NICHT);
  }
  const beendet = beendetesAbo(alle, kennungInKopie);
  if (!beendet) return ohneAntwort(ABGLEICH_ERGEBNIS.WEISS_NICHT);
  return { ...zusammenstellen(beendet, planDesPreises(beendet, tarifZuPreis)), endetAm: null, kuendigungVorgemerkt: false };
}
