import { MS_PER_SECOND, fehler, ok, type Ergebnis, jetztMs } from "../utils/eingang.ts";
import {
  abbuchungsplan,
  aboStandAus,
  faelligeAus,
  laufenderStandAus,
  laufendesAboAus,
  type AboStand,
  type LaufenderStand,
  type LaufendesAbo,
  type Rechnung,
  type Vorschauquelle,
} from "./abo-lage.ts";
import type { Gutschrift, Tarifwechsel } from "./abo-entscheidung.ts";
import { KUNDENZUSTAND } from "./kundenzustand.ts";
import { tarifZuPreis } from "./subscribe.ts";

const KEIN_KUNDE = "no_customer";
const KEIN_ABO = "no_subscription";

type Config = Parameters<typeof tarifZuPreis>[0];

export interface AboLeser {
  listCustomerSubscriptions: (customerId: string) => Promise<unknown[]>;
  retrieveSubscriptionDetails: (subscriptionId: string) => Promise<unknown>;
  listCustomerInvoices: (
    customerId: string,
    nur?: { subscription: string; status: "open" | "paid" },
  ) => Promise<unknown>;
  previewNextInvoice: (quelle: Vorschauquelle) => Promise<unknown>;
  previewPlanChange: (wechsel: Tarifwechsel & { gutschrift: Gutschrift }) => Promise<unknown>;
}

interface Auftrag {
  billing: AboLeser;
  config: Config;
  customerId: string | null | undefined;
}

export async function laufendesAbo({
  billing,
  config,
  customerId,
}: Auftrag & { customerId: string }): Promise<Ergebnis<LaufendesAbo | null>> {
  const gelesen = laufenderStandAus(await billing.listCustomerSubscriptions(customerId), tarifZuPreis(config));
  if (!gelesen.ok) return gelesen;
  const stand = gelesen.wert;
  return ok(stand && (await mitEinzelheiten(billing, stand)));
}

export async function mitEinzelheiten(
  billing: Pick<AboLeser, "retrieveSubscriptionDetails">,
  stand: LaufenderStand,
): Promise<LaufendesAbo> {
  return laufendesAboAus(stand, await billing.retrieveSubscriptionDetails(stand.aboKennung));
}

export async function gebuchtesAbo({ billing, config, customerId }: Auftrag): Promise<Ergebnis<LaufendesAbo & { kunde: string }>> {
  if (!customerId) return fehler(KEIN_KUNDE);
  const gelesen = await laufendesAbo({ billing, config, customerId });
  if (!gelesen.ok) return gelesen;
  return gelesen.wert ? ok({ ...gelesen.wert, kunde: customerId }) : fehler(KEIN_ABO);
}

export async function faelligeRechnungen(
  billing: Pick<AboLeser, "listCustomerInvoices">,
  customerId: string,
  laufend: LaufendesAbo,
): Promise<Rechnung[]> {
  if (laufend.stand.ergebnis !== KUNDENZUSTAND.ZAHLUNG_OFFEN) return [];
  const nur = { subscription: laufend.stand.aboKennung, status: "open" } as const;
  return faelligeAus(await billing.listCustomerInvoices(customerId, nur), laufend);
}

export async function aboStandFuer({ billing, config, customerId }: Auftrag): Promise<Ergebnis<AboStand>> {
  if (!customerId) return ok(aboStandAus({ laufend: null, wechsel: null, vorschau: null, rechnungen: [] }));
  const gelesen = await laufendesAbo({ billing, config, customerId });
  if (!gelesen.ok) return gelesen;
  const laufend = gelesen.wert;
  if (!laufend) {
    const rechnungen = await billing.listCustomerInvoices(customerId);
    return ok(aboStandAus({ laufend, wechsel: null, vorschau: null, rechnungen }));
  }
  const plan = abbuchungsplan({ laufend, tarife: tarifZuPreis(config), jetzt: jetztMs() / MS_PER_SECOND });
  if (!plan.ok) return plan;
  const { wechsel, quelle } = plan.wert;
  const [vorschau, rechnungen] = await Promise.all([
    quelle && billing.previewNextInvoice(quelle),
    billing.listCustomerInvoices(customerId),
  ]);
  return ok(aboStandAus({ laufend, wechsel, vorschau, rechnungen }));
}
