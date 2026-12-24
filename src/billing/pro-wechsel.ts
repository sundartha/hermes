import { z } from "zod";
import { MS_PER_SECOND } from "../utils/timer.ts";
import { fehler, ok, type Ergebnis } from "../utils/ergebnis.ts";
import { jetztMs } from "../utils/zeitquelle.ts";
import { gebuchtesAbo, laufenderStand, vorgemerkterWechsel, type AboLeser, type LaufendesAbo } from "./abo-stand.ts";
import { KUNDENZUSTAND, type Kundenzustand } from "./kundenzustand.ts";
import { priceIdForPlan, tarifZuPreis } from "./subscribe.ts";

const WECHSEL_NICHT_MOEGLICH = "upgrade_not_possible";

const DIFFERENZZEILE = z.object({
  parent: z.object({ subscription_item_details: z.object({ proration: z.literal(true) }) }),
});
const WECHSELVORSCHAU = z.object({
  amount_due: z.number().int(),
  currency: z.string(),
  lines: z.object({ has_more: z.literal(false), data: z.array(DIFFERENZZEILE).min(1) }),
});

type Config = Parameters<typeof priceIdForPlan>[1];

export interface ProWechsel {
  abo: string;
  posten: string;
  preis: string;
  kuendigungVorgemerkt: boolean;
}

export interface ProVorschau {
  amountCents: number;
  currency: string;
  prorationDate: number;
}

export function proWechselAus(stand: Kundenzustand, config: Config): ProWechsel | null {
  const { ergebnis, planSlug, aboKennung, postenKennung, kuendigungVorgemerkt } = stand;
  const preis = priceIdForPlan("business", config);
  const laufenderStarter = ergebnis === KUNDENZUSTAND.AKTIV && planSlug === "starter";
  if (!laufenderStarter || !aboKennung || !postenKennung || !preis) return null;
  return { abo: aboKennung, posten: postenKennung, preis, kuendigungVorgemerkt };
}

export async function proWechselFuer({
  billing,
  config,
  customerId,
}: {
  billing: Pick<AboLeser, "listCustomerSubscriptions">;
  config: Config;
  customerId: string;
}): Promise<ProWechsel | null> {
  const gelesen = await laufenderStand({ billing, config, customerId });
  return gelesen.ok && gelesen.wert ? proWechselAus(gelesen.wert, config) : null;
}

export function vormerkungAmLaufendenPro(laufend: LaufendesAbo, config: Config): Ergebnis<boolean> {
  const { ergebnis, planSlug, kuendigungVorgemerkt } = laufend.stand;
  if (ergebnis !== KUNDENZUSTAND.AKTIV || planSlug !== "business") return fehler(WECHSEL_NICHT_MOEGLICH);
  if (kuendigungVorgemerkt) return ok(true);
  const wechsel = vorgemerkterWechsel(laufend, tarifZuPreis(config));
  return wechsel.ok ? ok(wechsel.wert !== null) : wechsel;
}

async function betragVonStripe(billing: AboLeser, wechsel: ProWechsel, prorationDate: number): Promise<ProVorschau> {
  const vorschau = WECHSELVORSCHAU.safeParse(await billing.previewPlanChange({ ...wechsel, prorationDate }));
  if (!vorschau.success) throw new Error(`Wechselvorschau ohne sicheren Betrag abo=${wechsel.abo}: ${vorschau.error.message}`);
  return { amountCents: vorschau.data.amount_due, currency: vorschau.data.currency, prorationDate };
}

export async function proVorschauFuer({
  billing,
  config,
  customerId,
}: {
  billing: AboLeser;
  config: Config;
  customerId: string | null | undefined;
}): Promise<Ergebnis<ProVorschau>> {
  const gelesen = await gebuchtesAbo({ billing, config, customerId });
  if (!gelesen.ok) return gelesen;
  const laufend = gelesen.wert;
  const prorationDate = Math.floor(jetztMs() / MS_PER_SECOND);
  const wechsel = proWechselAus(laufend.stand, config);
  if (wechsel) return ok(await betragVonStripe(billing, wechsel, prorationDate));
  const vormerkung = vormerkungAmLaufendenPro(laufend, config);
  if (!vormerkung.ok) return vormerkung;
  if (!vormerkung.wert) return fehler(WECHSEL_NICHT_MOEGLICH);
  const [{ price }] = laufend.abo.items.data;
  return ok({ amountCents: 0, currency: price.currency, prorationDate });
}
