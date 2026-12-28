import { z } from "zod";
import { MS_PER_SECOND, fehler, ok, type Ergebnis } from "../utils/eingang.ts";
import { endetMitDerPeriode, vorgemerkterWechsel, type LaufendesAbo, type Rechnung } from "./abo-lage.ts";
import { KUNDENZUSTAND, type Kundenzustand } from "./kundenzustand.ts";
import { priceIdForPlan, tarifZuPreis } from "./subscribe.ts";

const WECHSEL_NICHT_MOEGLICH = "upgrade_not_possible";
const HERABSTUFEN_NICHT_MOEGLICH = "downgrade_not_possible";
export const SCHON_IM_TARIF = "already_on_plan";
export const KUENDIGUNG_UNGESEHEN = "cancellation_pending";
const ZEITPLAN_NICHT_UMSCHREIBBAR = "subscription_unclear";
const EINRICHTUNG_UNVOLLSTAENDIG = "setup_incomplete";
export const EINRICHTUNG_NICHT_GEFUNDEN = "setup_not_found";

const VORSCHAU_GILT_S = 900;

const PRO_AUFTRAG_MERKMAL = "pro_auftrag";
const MIT_KUENDIGUNG = "gekuendigt";
const OHNE_KUENDIGUNG = "laufend";

const DIFFERENZZEILE = z.object({
  parent: z.object({ subscription_item_details: z.object({ proration: z.literal(true) }) }),
});
const WECHSELVORSCHAU = z.object({
  amount_due: z.number().int(),
  currency: z.string(),
  lines: z.object({ has_more: z.literal(false), data: z.array(DIFFERENZZEILE).min(1) }),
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

export interface ProWechsel {
  abo: string;
  posten: string;
  preis: string;
}

export interface ProVorschau {
  amountCents: number;
  currency: string;
  prorationDate: number;
}

export interface ProAuftrag {
  prorationDate: number;
  liftsCancellation: boolean;
}

export type ProSchritt = "aufheben" | "merken" | "nichts";

export function proWechselAus(stand: Kundenzustand, config: Config): ProWechsel | null {
  const { ergebnis, planSlug, aboKennung, postenKennung } = stand;
  const preis = priceIdForPlan("business", config);
  const laufenderStarter = ergebnis === KUNDENZUSTAND.AKTIV && planSlug === "starter";
  if (!laufenderStarter || !aboKennung || !postenKennung || !preis) return null;
  return { abo: aboKennung, posten: postenKennung, preis };
}

function vormerkungAmLaufendenPro(laufend: LaufendesAbo, config: Config, jetzt: number): Ergebnis<boolean> {
  const { ergebnis, planSlug, kuendigungVorgemerkt } = laufend.stand;
  if (ergebnis !== KUNDENZUSTAND.AKTIV || planSlug !== "business") return fehler(WECHSEL_NICHT_MOEGLICH);
  if (kuendigungVorgemerkt) return ok(true);
  const wechsel = vorgemerkterWechsel(laufend, tarifZuPreis(config), jetzt);
  return wechsel.ok ? ok(wechsel.wert !== null) : wechsel;
}

export function proVorschauWeg({
  laufend,
  config,
  jetzt,
}: {
  laufend: LaufendesAbo;
  config: Config;
  jetzt: number;
}): Ergebnis<{ erfragen: ProWechsel } | { vorschau: ProVorschau }> {
  const wechsel = proWechselAus(laufend.stand, config);
  if (wechsel) return ok({ erfragen: wechsel });
  const vormerkung = vormerkungAmLaufendenPro(laufend, config, jetzt);
  if (!vormerkung.ok) return vormerkung;
  if (!vormerkung.wert) return fehler(WECHSEL_NICHT_MOEGLICH);
  const [{ price }] = laufend.abo.items.data;
  return ok({ vorschau: { amountCents: 0, currency: price.currency, prorationDate: jetzt } });
}

export function wechselbetragAus(antwort: unknown, { abo, prorationDate }: { abo: string; prorationDate: number }): ProVorschau {
  const vorschau = WECHSELVORSCHAU.safeParse(antwort);
  if (!vorschau.success) throw new Error(`Wechselvorschau ohne sicheren Betrag abo=${abo}: ${vorschau.error.message}`);
  return { amountCents: vorschau.data.amount_due, currency: vorschau.data.currency, prorationDate };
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

export function proAuftragMerkmal(zeitpunkt: number, mitKuendigung: boolean): Record<string, string> {
  const kuendigung = mitKuendigung ? MIT_KUENDIGUNG : OHNE_KUENDIGUNG;
  return { [PRO_AUFTRAG_MERKMAL]: `${String(zeitpunkt)}:${kuendigung}` };
}

export function gemerkterProAuftrag({ abo }: LaufendesAbo): { zeitpunkt: number; mitKuendigung: boolean } {
  const [zeitpunkt, kuendigung] = abo.metadata[PRO_AUFTRAG_MERKMAL]?.split(":") ?? [];
  return { zeitpunkt: Number(zeitpunkt), mitKuendigung: kuendigung === MIT_KUENDIGUNG };
}

export function schrittZurAltenKuendigung({ stand }: LaufendesAbo, warGekuendigt: boolean): ProSchritt {
  if (!warGekuendigt) return "nichts";
  return stand.kuendigungVorgemerkt ? "aufheben" : "merken";
}

export function schrittBeiLaufendemPro({
  laufend,
  auftrag: { prorationDate, liftsCancellation },
  config,
  jetzt,
}: {
  laufend: LaufendesAbo;
  auftrag: ProAuftrag;
  config: Config;
  jetzt: number;
}): Ergebnis<ProSchritt> {
  const vormerkung = vormerkungAmLaufendenPro(laufend, config, jetzt);
  if (!vormerkung.ok) return vormerkung;
  const gemerkt = gemerkterProAuftrag(laufend);
  if (gemerkt.zeitpunkt === prorationDate) return ok(schrittZurAltenKuendigung(laufend, gemerkt.mitKuendigung));
  if (kuendigungUngesehen(laufend, liftsCancellation)) return fehler(KUENDIGUNG_UNGESEHEN);
  return ok(vormerkung.wert ? "aufheben" : "nichts");
}

export function hindernisFuerStarter(laufend: LaufendesAbo, hebtKuendigungAuf: boolean): string | null {
  const { stand } = laufend;
  if (stand.planSlug === "starter") return SCHON_IM_TARIF;
  if (stand.ergebnis !== KUNDENZUSTAND.AKTIV || !stand.postenKennung) return HERABSTUFEN_NICHT_MOEGLICH;
  return kuendigungUngesehen(laufend, hebtKuendigungAuf) ? KUENDIGUNG_UNGESEHEN : null;
}

export function starterVorgemerkt(laufend: LaufendesAbo, config: Config, jetzt: number): Ergebnis<boolean> {
  const wechsel = vorgemerkterWechsel(laufend, tarifZuPreis(config), jetzt);
  if (!wechsel.ok) return wechsel;
  const { kuendigungVorgemerkt, currentPeriodEnd } = laufend.stand;
  const zumPeriodenende = wechsel.wert?.planSlug === "starter" && wechsel.wert.at === currentPeriodEnd;
  return ok(zumPeriodenende && !kuendigungVorgemerkt && !endetMitDerPeriode(laufend.stand));
}

export function starterVormerkungZuLoesen(laufend: LaufendesAbo, config: Config, jetzt: number): Ergebnis<boolean> {
  if (laufend.stand.planSlug !== "business") return fehler(SCHON_IM_TARIF);
  const wechsel = vorgemerkterWechsel(laufend, tarifZuPreis(config), jetzt);
  return wechsel.ok ? ok(wechsel.wert !== null) : wechsel;
}

export function zeitplanZuErneuern(laufend: LaufendesAbo, config: Config, jetzt: number): Ergebnis<boolean> {
  const phasen = laufend.abo.schedule?.phases ?? [];
  if (!phasen.some(({ start_date }) => start_date > jetzt)) return ok(false);
  const starter = starterVorgemerkt(laufend, config, jetzt);
  if (!starter.ok) return starter;
  return starter.wert && laufend.stand.postenKennung ? ok(true) : fehler(ZEITPLAN_NICHT_UMSCHREIBBAR);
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

export function starterZeitplan({
  laufend: { stand, abo },
  zeitplan,
  config,
}: {
  laufend: LaufendesAbo;
  zeitplan: unknown;
  config: Config;
}): { id: string; felder: Record<string, string> } {
  const { id, current_phase, phases } = VORHANDENER_ZEITPLAN.parse(zeitplan);
  const laufende = phases.find(({ start_date }) => start_date === current_phase.start_date);
  const [{ price: laufenderPreis }] = abo.items.data;
  const starter = priceIdForPlan("starter", config);
  const { currentPeriodEnd } = stand;
  if (!laufende || !starter || currentPeriodEnd === null) {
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
    "phases[1][items][0][price]": starter,
    "phases[1][items][0][quantity]": "1",
    ...rabattFelder("phases[1]", laufende.discounts),
  };
  return { id, felder };
}
