import { KUNDENZUSTAND, kundenzustandAus } from "./kundenzustand.ts";
import { priceIdForPlan, tarifZuPreis } from "./subscribe.ts";

export interface ProWechsel {
  abo: string;
  posten: string;
  preis: string;
}

interface Auftrag {
  billing: { listCustomerSubscriptions: (customerId: string) => Promise<unknown[]> };
  config: Parameters<typeof priceIdForPlan>[1];
  customerId: string;
}

export async function proWechselFuer({ billing, config, customerId }: Auftrag): Promise<ProWechsel | null> {
  const abos = await billing.listCustomerSubscriptions(customerId);
  const stand = kundenzustandAus(abos, { tarifZuPreis: tarifZuPreis(config), kennungInKopie: null });
  const preis = priceIdForPlan("business", config);
  const laufenderStarter =
    stand.ergebnis === KUNDENZUSTAND.AKTIV && stand.planSlug === "starter" && !stand.kuendigungVorgemerkt;
  if (!laufenderStarter || !stand.aboKennung || !stand.postenKennung || !preis) return null;
  return { abo: stand.aboKennung, posten: stand.postenKennung, preis };
}
