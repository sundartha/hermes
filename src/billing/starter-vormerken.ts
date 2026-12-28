import { z } from "zod";
import { MS_PER_SECOND, jetztMs, ok, type Ergebnis } from "../utils/eingang.ts";
import { endetMitDerPeriode, vorgemerkterWechsel, type LaufendesAbo } from "./abo-lage.ts";
import { priceIdForPlan, tarifZuPreis } from "./subscribe.ts";

const RABATT = z.object({
  discount: z.string().nullish(),
  coupon: z.string().nullish(),
  promotion_code: z.string().nullish(),
});
const RABATT_ARTEN = ["discount", "coupon", "promotion_code"] as const;
const ZEITPLAN = z.object({
  id: z.string(),
  current_phase: z.object({ start_date: z.number() }),
  phases: z.array(z.object({ start_date: z.number(), discounts: z.array(RABATT).default([]) })),
});
const KARTE = z.object({ id: z.string() }).nullable();

type Config = Parameters<typeof priceIdForPlan>[1];
type Rabatte = z.infer<typeof RABATT>[];

export interface ZeitplanSchreiber {
  createSubscriptionSchedule: (subscriptionId: string) => Promise<unknown>;
  updateSubscriptionSchedule: (scheduleId: string, felder: Record<string, string>) => Promise<unknown>;
}

export function starterVorgemerkt(laufend: LaufendesAbo, config: Config): Ergebnis<boolean> {
  const wechsel = vorgemerkterWechsel(laufend, tarifZuPreis(config), jetztMs() / MS_PER_SECOND);
  if (!wechsel.ok) return wechsel;
  const { kuendigungVorgemerkt, currentPeriodEnd } = laufend.stand;
  const zumPeriodenende = wechsel.wert?.planSlug === "starter" && wechsel.wert.at === currentPeriodEnd;
  return ok(zumPeriodenende && !kuendigungVorgemerkt && !endetMitDerPeriode(laufend.stand));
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

function zeitplanFelder({ stand, abo }: LaufendesAbo, zeitplan: z.infer<typeof ZEITPLAN>, config: Config) {
  const laufende = zeitplan.phases.find(({ start_date }) => start_date === zeitplan.current_phase.start_date);
  const [{ price: laufenderPreis }] = abo.items.data;
  const starter = priceIdForPlan("starter", config);
  const { currentPeriodEnd } = stand;
  if (!laufende || !starter || currentPeriodEnd === null) {
    throw new Error(`Zeitplan nicht schreibbar zeitplan=${zeitplan.id}`);
  }
  const karte = KARTE.parse(abo.default_payment_method);
  return {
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
}

export async function schreibeStarterZeitplan({
  billing,
  config,
  laufend,
}: {
  billing: ZeitplanSchreiber;
  config: Config;
  laufend: LaufendesAbo;
}): Promise<void> {
  const vorhanden = laufend.abo.schedule ?? (await billing.createSubscriptionSchedule(laufend.stand.aboKennung));
  const zeitplan = ZEITPLAN.parse(vorhanden);
  await billing.updateSubscriptionSchedule(zeitplan.id, zeitplanFelder(laufend, zeitplan, config));
}
