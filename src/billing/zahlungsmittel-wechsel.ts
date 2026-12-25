import { z } from "zod";
import { MS_PER_SECOND } from "../utils/timer.ts";
import { fehler, ok, type Ergebnis } from "../utils/ergebnis.ts";
import { jetztMs } from "../utils/zeitquelle.ts";
import { gebuchtesAbo, type AboLeser, type LaufendesAbo } from "./abo-stand.ts";
import { rechnungsBefund, type RechnungsLeser } from "./rechnung-ergebnis.ts";
import {
  schreibeStarterZeitplan,
  starterVorgemerkt,
  type ZeitplanSchreiber,
} from "./starter-vormerken.ts";

const ZEITPLAN_NICHT_UMSCHREIBBAR = "subscription_unclear";
const EINRICHTUNG_UNVOLLSTAENDIG = "setup_incomplete";
export const EINRICHTUNG_NICHT_GEFUNDEN = "setup_not_found";

const EINRICHTUNG = z.object({
  customer: z.string().nullable(),
  status: z.string(),
  payment_method: z.string().nullable(),
});
const NEUE_EINRICHTUNG = z.object({ client_secret: z.string().min(1) });

type Config = Parameters<typeof starterVorgemerkt>[1];

export interface ZahlungsmittelSchreiber extends RechnungsLeser, ZeitplanSchreiber {
  createSetupIntent: (customerId: string) => Promise<unknown>;
  retrieveSetupIntent: (setupIntentId: string) => Promise<unknown>;
  setSubscriptionPaymentMethod: (
    subscriptionId: string,
    paymentMethodId: string,
  ) => Promise<unknown>;
  voidInvoice: (invoiceId: string) => Promise<unknown>;
}

interface Uebernahme {
  billing: ZahlungsmittelSchreiber;
  config: Config;
  kunde: string;
  laufend: LaufendesAbo;
  neuLesen: () => Promise<LaufendesAbo | null>;
}

export async function einrichtungBeginnen({
  billing,
  config,
  customerId,
}: {
  billing: AboLeser & Pick<ZahlungsmittelSchreiber, "createSetupIntent">;
  config: Config;
  customerId: string | null | undefined;
}): Promise<Ergebnis<{ clientSecret: string }>> {
  const gelesen = await gebuchtesAbo({ billing, config, customerId });
  if (!gelesen.ok) return gelesen;
  const einrichtung = NEUE_EINRICHTUNG.parse(await billing.createSetupIntent(gelesen.wert.kunde));
  return ok({ clientSecret: einrichtung.client_secret });
}

async function offenenWechselStornieren({ billing, laufend }: Uebernahme): Promise<void> {
  const { pending_update: offen, latest_invoice: rechnung } = laufend.abo;
  if (!offen || !rechnung) return;
  try {
    await billing.voidInvoice(rechnung);
  } catch (err) {
    const { art } = await rechnungsBefund(billing, rechnung);
    if (art === "freigabe" || art === "abgelehnt") throw err;
  }
}

function zeitplanMitZukunft({ laufend, config }: Uebernahme): Ergebnis<boolean> {
  const jetzt = jetztMs() / MS_PER_SECOND;
  const phasen = laufend.abo.schedule?.phases ?? [];
  if (!phasen.some(({ start_date }) => start_date > jetzt)) return ok(false);
  const starter = starterVorgemerkt(laufend, config);
  if (!starter.ok) return starter;
  return starter.wert && laufend.stand.postenKennung
    ? ok(true)
    : fehler(ZEITPLAN_NICHT_UMSCHREIBBAR);
}

export async function zahlungsmittelUebernehmen(
  uebernahme: Uebernahme,
  setupIntentId: string,
): Promise<Ergebnis<{ status: "done" }>> {
  const { billing, config, kunde, laufend, neuLesen } = uebernahme;
  const gelesen = await billing.retrieveSetupIntent(setupIntentId);
  const einrichtung = gelesen === null ? null : EINRICHTUNG.parse(gelesen);
  if (einrichtung?.customer !== kunde) return fehler(EINRICHTUNG_NICHT_GEFUNDEN);
  const { status, payment_method: zahlungsmittel } = einrichtung;
  if (status !== "succeeded" || !zahlungsmittel) return fehler(EINRICHTUNG_UNVOLLSTAENDIG);
  const zeitplan = zeitplanMitZukunft(uebernahme);
  if (!zeitplan.ok) return zeitplan;
  await offenenWechselStornieren(uebernahme);
  await billing.setSubscriptionPaymentMethod(laufend.stand.aboKennung, zahlungsmittel);
  if (zeitplan.wert) {
    const frisch = await neuLesen();
    if (!frisch) throw new Error("Abo nach dem Zahlungsmittelwechsel nicht lesbar");
    await schreibeStarterZeitplan({ billing, config, laufend: frisch });
  }
  return ok({ status: "done" });
}
