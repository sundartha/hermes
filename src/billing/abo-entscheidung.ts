import { z } from "zod";
import { fehler, ok, type Ergebnis } from "../utils/eingang.ts";
import { endetMitDerPeriode, vorgemerkterWechsel, type LaufendesAbo } from "./abo-lage.ts";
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

export function proWechselAus(stand: Kundenzustand, config: Config): ProWechsel | null {
  const { ergebnis, planSlug, aboKennung, postenKennung } = stand;
  const preis = priceIdForPlan("business", config);
  const laufenderStarter = ergebnis === KUNDENZUSTAND.AKTIV && planSlug === "starter";
  if (!laufenderStarter || !aboKennung || !postenKennung || !preis) return null;
  return { abo: aboKennung, posten: postenKennung, preis };
}

export function vormerkungAmLaufendenPro(laufend: LaufendesAbo, config: Config, jetzt: number): Ergebnis<boolean> {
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

export function mussGekuendigtWerden({ stand, abo }: LaufendesAbo): boolean {
  return abo.schedule !== null || !endetMitDerPeriode(stand);
}

export function felderZumZuruecknehmen({ abo }: LaufendesAbo): Kuendigungsfelder {
  return abo.cancel_at_period_end
    ? { cancel_at_period_end: "false" }
    : { cancel_at: "", proration_behavior: "none" };
}
