import { z } from "zod";
import { istHoehererTarif } from "../begriffe/eingang.ts";
import { MS_PER_SECOND, fehler, ok, type Ergebnis } from "../utils/eingang.ts";
import { endetMitDerPeriode, vorgemerkterWechsel, type LaufendesAbo, type Rechnung } from "./abo-lage.ts";
import { KUNDENZUSTAND } from "./kundenzustand.ts";
import { priceIdForPlan, tarifZuPreis } from "./subscribe.ts";

export const WECHSEL_NICHT_MOEGLICH = "upgrade_not_possible";
const HERABSTUFEN_NICHT_MOEGLICH = "downgrade_not_possible";
export const SCHON_IM_TARIF = "already_on_plan";
export const KUENDIGUNG_UNGESEHEN = "cancellation_pending";
const ZEITPLAN_NICHT_UMSCHREIBBAR = "subscription_unclear";
const EINRICHTUNG_UNVOLLSTAENDIG = "setup_incomplete";
export const EINRICHTUNG_NICHT_GEFUNDEN = "setup_not_found";

const VORSCHAU_GILT_S = 900;

const AUFTRAG_MERKMAL = "pro_auftrag";
const MIT_KUENDIGUNG = "gekuendigt";
const OHNE_KUENDIGUNG = "laufend";

const WECHSELZEILE = z.object({
  amount: z.number().int(),
  parent: z.object({ subscription_item_details: z.object({ proration: z.boolean() }).nullish() }),
});
const WECHSELVORSCHAU = z.object({
  amount_due: z.number().int(),
  currency: z.string(),
  lines: z.object({ has_more: z.literal(false), data: z.array(WECHSELZEILE) }),
});

const EINRICHTUNG = z.object({
  customer: z.string().nullable(),
  status: z.string(),
  payment_method: z.string().nullable(),
});

const RABATT = z.object({
  discount: z.string().nullish(),
  coupon: z.string().nullish(),
  promotion_code: z.string().nullish(),
});
const RABATT_ARTEN = ["discount", "coupon", "promotion_code"] as const;
const VORHANDENER_ZEITPLAN = z.object({
  id: z.string(),
  current_phase: z.object({ start_date: z.number() }),
  phases: z.array(z.object({ start_date: z.number(), discounts: z.array(RABATT).default([]) })),
});

type Rabatte = z.infer<typeof RABATT>[];

export type Kuendigungsfelder =
  { cancel_at_period_end: "true" | "false" } | { cancel_at: ""; proration_behavior: "none" };

type Config = Parameters<typeof priceIdForPlan>[1];

export interface Tarifwechsel {
  abo: string;
  posten: string;
  preis: string;
}

export interface Gutschrift {
  cents: number;
  produkt: string;
  waehrung: string;
}

export interface Wechselvorschau {
  amountCents: number;
  creditCents: number;
  currency: string;
  prorationDate: number;
}

export interface Herabstufung {
  plan: string;
  liftsCancellation: boolean;
}

export interface Hochstufung extends Herabstufung {
  prorationDate: number;
  creditCents: number;
}

export type Aufhebungsschritt = "aufheben" | "merken" | "nichts";

interface Tariffrage {
  laufend: LaufendesAbo;
  plan: string;
  config: Config;
  jetzt: number;
}

export function hochstufungAus({ laufend, plan, config, jetzt }: Tariffrage): Ergebnis<Tarifwechsel> {
  const { ergebnis, planSlug, aboKennung, postenKennung } = laufend.stand;
  const preis = priceIdForPlan(plan, config);
  const nachOben = ergebnis === KUNDENZUSTAND.AKTIV && istHoehererTarif(plan, planSlug);
  if (!nachOben || !postenKennung || !preis) return fehler(WECHSEL_NICHT_MOEGLICH);
  const vorgemerkt = vorgemerkterWechsel(laufend, tarifZuPreis(config), jetzt);
  if (!vorgemerkt.ok) return vorgemerkt;
  return vorgemerkt.wert ? fehler(WECHSEL_NICHT_MOEGLICH) : ok({ abo: aboKennung, posten: postenKennung, preis });
}

function vormerkungAmLaufendenTarif({ laufend, config, jetzt }: Omit<Tariffrage, "plan">): Ergebnis<boolean> {
  const { ergebnis, kuendigungVorgemerkt } = laufend.stand;
  if (ergebnis !== KUNDENZUSTAND.AKTIV) return fehler(WECHSEL_NICHT_MOEGLICH);
  if (kuendigungVorgemerkt) return ok(true);
  const wechsel = vorgemerkterWechsel(laufend, tarifZuPreis(config), jetzt);
  return wechsel.ok ? ok(wechsel.wert !== null) : wechsel;
}

export function wechselvorschauWeg(frage: Tariffrage): Ergebnis<{ erfragen: Tarifwechsel } | { vorschau: Wechselvorschau }> {
  const { laufend, plan, jetzt } = frage;
  if (laufend.stand.planSlug !== plan) {
    const wechsel = hochstufungAus(frage);
    return wechsel.ok ? ok({ erfragen: wechsel.wert }) : wechsel;
  }
  const vormerkung = vormerkungAmLaufendenTarif(frage);
  if (!vormerkung.ok) return vormerkung;
  if (!vormerkung.wert) return fehler(WECHSEL_NICHT_MOEGLICH);
  const [{ price }] = laufend.abo.items.data;
  return ok({ vorschau: { amountCents: 0, creditCents: 0, currency: price.currency, prorationDate: jetzt } });
}

function istVollerMonatMitAbzug(zeilen: z.infer<typeof WECHSELZEILE>[], gutschriftInCents: number): boolean {
  const monate = zeilen.filter(({ parent }) => parent.subscription_item_details?.proration === false);
  const uebrige = zeilen.filter((zeile) => !monate.includes(zeile)).map(({ amount }) => amount);
  const abzuege = gutschriftInCents > 0 ? [-gutschriftInCents] : [];
  return monate.length === 1 && uebrige.length === abzuege.length && uebrige.every((betrag) => betrag === abzuege[0]);
}

export function wechselbetragAus(
  antwort: unknown,
  { abo, prorationDate, creditCents }: { abo: string; prorationDate: number; creditCents: number },
): Wechselvorschau {
  const vorschau = WECHSELVORSCHAU.safeParse(antwort);
  if (!vorschau.success) throw new Error(`Wechselvorschau ohne sicheren Betrag abo=${abo}: ${vorschau.error.message}`);
  const { amount_due: amountCents, currency, lines } = vorschau.data;
  if (!istVollerMonatMitAbzug(lines.data, creditCents)) throw new Error(`Wechselvorschau ohne sicheren Betrag abo=${abo}: andere Zeilen als Monatspreis und Abzug`);
  return { amountCents, creditCents, currency, prorationDate };
}

export function vorschauGilt({
  prorationDate,
  periodenBeginn,
  jetzt,
}: {
  prorationDate: number;
  periodenBeginn: number;
  jetzt: number;
}): boolean {
  return prorationDate <= jetzt && prorationDate >= jetzt - VORSCHAU_GILT_S && prorationDate >= periodenBeginn;
}

export function mussGekuendigtWerden({ stand, abo }: LaufendesAbo): boolean {
  return abo.schedule !== null || !endetMitDerPeriode(stand);
}

export function felderZumZuruecknehmen({ abo }: LaufendesAbo): Kuendigungsfelder {
  return abo.cancel_at_period_end
    ? { cancel_at_period_end: "false" }
    : { cancel_at: "", proration_behavior: "none" };
}

export const kuendigungUngesehen = ({ stand }: LaufendesAbo, hebtKuendigungAuf: boolean): boolean =>
  stand.kuendigungVorgemerkt && !hebtKuendigungAuf;

export function auftragsMerkmal(zeitpunkt: number, mitKuendigung: boolean): Record<string, string> {
  const kuendigung = mitKuendigung ? MIT_KUENDIGUNG : OHNE_KUENDIGUNG;
  return { [AUFTRAG_MERKMAL]: `${String(zeitpunkt)}:${kuendigung}` };
}

export function gemerkterAuftrag({ abo }: LaufendesAbo): { zeitpunkt: number; mitKuendigung: boolean } {
  const [zeitpunkt, kuendigung] = abo.metadata[AUFTRAG_MERKMAL]?.split(":") ?? [];
  return { zeitpunkt: Number(zeitpunkt), mitKuendigung: kuendigung === MIT_KUENDIGUNG };
}

export function schrittZurAltenKuendigung({ stand }: LaufendesAbo, warGekuendigt: boolean): Aufhebungsschritt {
  if (!warGekuendigt) return "nichts";
  return stand.kuendigungVorgemerkt ? "aufheben" : "merken";
}

export function schrittImLaufendenTarif({
  laufend,
  auftrag: { prorationDate, liftsCancellation },
  config,
  jetzt,
}: {
  laufend: LaufendesAbo;
  auftrag: Omit<Hochstufung, "plan">;
  config: Config;
  jetzt: number;
}): Ergebnis<Aufhebungsschritt> {
  const vormerkung = vormerkungAmLaufendenTarif({ laufend, config, jetzt });
  if (!vormerkung.ok) return vormerkung;
  const gemerkt = gemerkterAuftrag(laufend);
  if (gemerkt.zeitpunkt === prorationDate) return ok(schrittZurAltenKuendigung(laufend, gemerkt.mitKuendigung));
  if (kuendigungUngesehen(laufend, liftsCancellation)) return fehler(KUENDIGUNG_UNGESEHEN);
  return ok(vormerkung.wert ? "aufheben" : "nichts");
}

export function hindernisFuerHerabstufung(laufend: LaufendesAbo, { plan, liftsCancellation }: Herabstufung): string | null {
  const { ergebnis, planSlug, postenKennung } = laufend.stand;
  if (planSlug === plan) return SCHON_IM_TARIF;
  const nachUnten = istHoehererTarif(planSlug, plan);
  if (!nachUnten || ergebnis !== KUNDENZUSTAND.AKTIV || !postenKennung) return HERABSTUFEN_NICHT_MOEGLICH;
  return kuendigungUngesehen(laufend, liftsCancellation) ? KUENDIGUNG_UNGESEHEN : null;
}

export function vorgemerkteHerabstufung(laufend: LaufendesAbo, config: Config, jetzt: number): Ergebnis<string | null> {
  const wechsel = vorgemerkterWechsel(laufend, tarifZuPreis(config), jetzt);
  if (!wechsel.ok) return wechsel;
  const { planSlug, kuendigungVorgemerkt, currentPeriodEnd } = laufend.stand;
  if (!wechsel.wert || kuendigungVorgemerkt || endetMitDerPeriode(laufend.stand)) return ok(null);
  const { planSlug: danach, at } = wechsel.wert;
  return ok(istHoehererTarif(planSlug, danach) && at === currentPeriodEnd ? danach : null);
}

export function istVorgemerkt({ laufend, plan, config, jetzt }: Omit<Tariffrage, "laufend"> & { laufend: LaufendesAbo | null }): boolean {
  const vorgemerkt = laufend ? vorgemerkteHerabstufung(laufend, config, jetzt) : ok(null);
  return vorgemerkt.ok && vorgemerkt.wert === plan;
}

export function vormerkungZuLoesen({ laufend, plan, config, jetzt }: Tariffrage): Ergebnis<boolean> {
  if (laufend.stand.planSlug !== plan) return fehler(SCHON_IM_TARIF);
  const wechsel = vorgemerkterWechsel(laufend, tarifZuPreis(config), jetzt);
  return wechsel.ok ? ok(wechsel.wert !== null) : wechsel;
}

export function zeitplanZuErneuern(laufend: LaufendesAbo, config: Config, jetzt: number): Ergebnis<string | null> {
  const phasen = laufend.abo.schedule?.phases ?? [];
  if (!phasen.some(({ start_date }) => start_date > jetzt)) return ok(null);
  const danach = vorgemerkteHerabstufung(laufend, config, jetzt);
  return danach.ok && danach.wert && laufend.stand.postenKennung ? danach : fehler(ZEITPLAN_NICHT_UMSCHREIBBAR);
}

export function eingerichtetesMittel(antwortVonStripe: unknown, kunde: string): Ergebnis<string> {
  const einrichtung = EINRICHTUNG.nullable().parse(antwortVonStripe);
  if (einrichtung?.customer !== kunde) return fehler(EINRICHTUNG_NICHT_GEFUNDEN);
  const { status, payment_method: zahlungsmittel } = einrichtung;
  return status === "succeeded" && zahlungsmittel ? ok(zahlungsmittel) : fehler(EINRICHTUNG_UNVOLLSTAENDIG);
}

export function betragAngekuendigt(rechnungen: Rechnung[], announcedCents: number): boolean {
  const faelligeCents = rechnungen.reduce((summe, { amount_remaining }) => summe + amount_remaining, 0);
  return faelligeCents <= announcedCents;
}

export function vertragsdatum(abgeschlossenAm: number | null, jetzt: Date): Date {
  return abgeschlossenAm === null ? jetzt : new Date(abgeschlossenAm * MS_PER_SECOND);
}

function rabattFelder(phase: string, rabatte: Rabatte): Record<string, string> {
  const felder: Record<string, string> = {};
  for (const [stelle, rabatt] of rabatte.entries()) {
    for (const art of RABATT_ARTEN) {
      const kennung = rabatt[art];
      if (kennung) felder[`${phase}[discounts][${String(stelle)}][${art}]`] = kennung;
    }
  }
  return felder;
}

export function herabstufungsZeitplan({
  laufend: { stand, abo },
  plan,
  zeitplan,
  config,
}: {
  laufend: LaufendesAbo;
  plan: string;
  zeitplan: unknown;
  config: Config;
}): { id: string; felder: Record<string, string> } {
  const { id, current_phase, phases } = VORHANDENER_ZEITPLAN.parse(zeitplan);
  const laufende = phases.find(({ start_date }) => start_date === current_phase.start_date);
  const [{ price: laufenderPreis }] = abo.items.data;
  const preisDanach = priceIdForPlan(plan, config);
  const { currentPeriodEnd } = stand;
  if (!laufende || !preisDanach || currentPeriodEnd === null) {
    throw new Error(`Zeitplan nicht schreibbar zeitplan=${id}`);
  }
  const karte = abo.default_payment_method;
  const felder = {
    end_behavior: "release",
    proration_behavior: "none",
    "default_settings[automatic_tax][enabled]": String(abo.automatic_tax.enabled),
    ...(karte && { "default_settings[default_payment_method]": karte.id }),
    "phases[0][start_date]": String(laufende.start_date),
    "phases[0][end_date]": String(currentPeriodEnd),
    "phases[0][items][0][price]": laufenderPreis.id,
    "phases[0][items][0][quantity]": "1",
    ...rabattFelder("phases[0]", laufende.discounts),
    "phases[1][duration][interval]": "month",
    "phases[1][duration][interval_count]": "1",
    "phases[1][proration_behavior]": "none",
    "phases[1][items][0][price]": preisDanach,
    "phases[1][items][0][quantity]": "1",
    ...rabattFelder("phases[1]", laufende.discounts),
  };
  return { id, felder };
}
