import type { MinutenJeTarif } from "../config.ts";
import { MS_PER_SECOND, fehler, jetztMs, ok, type Ergebnis } from "../utils/eingang.ts";
import type { LaufendesAbo } from "./abo-lage.ts";
import type { AboLeser } from "./abo-stand.ts";
import { WECHSEL_NICHT_MOEGLICH, type Gutschrift } from "./abo-entscheidung.ts";
import { kontingentFuerTarif } from "./restminuten.ts";
import { restImZeitraum, type NutzungsSpeicher } from "./restminuten-lesen.ts";
import { gezahlterPreisAus, gutschriftCents } from "./wechselgutschrift.ts";

export interface GutschriftAbhaengigkeiten {
  store: NutzungsSpeicher;
  billing: Pick<AboLeser, "listCustomerInvoices">;
  config: { billing: { minutenJeTarif: MinutenJeTarif } };
  tenant: string;
}

export async function gutschriftFuer(
  { store, billing, config, tenant }: GutschriftAbhaengigkeiten,
  { laufend: { stand, abo }, kunde, prorationDate }: { laufend: LaufendesAbo; kunde: string; prorationDate: number },
): Promise<Ergebnis<Gutschrift>> {
  const [{ price, current_period_start: beginn }] = abo.items.data;
  const { aboKennung, planSlug, currentPeriodEnd: ende } = stand;
  const bezahlte = await billing.listCustomerInvoices(kunde, { subscription: aboKennung, status: "paid" });
  const gezahltCents = gezahlterPreisAus(bezahlte, beginn);
  if (gezahltCents === null || ende === null) {
    console.error(`[wechselgutschrift] laufender Monat ohne bezahlte Rechnung tenant=${tenant} abo=${aboKennung}`);
    return fehler(WECHSEL_NICHT_MOEGLICH);
  }
  const kontingent = kontingentFuerTarif(config.billing.minutenJeTarif, planSlug, price.id);
  const abIso = new Date(beginn * MS_PER_SECOND).toISOString();
  const restminuten = await restImZeitraum({ store, tenantId: tenant, abIso, kontingent, jetztMs: jetztMs() });
  const cents = gutschriftCents({ gezahltCents, zeitraum: { beginn, ende }, zeitpunkt: prorationDate, restminuten, kontingent });
  return ok({ cents, produkt: price.product, waehrung: price.currency });
}
