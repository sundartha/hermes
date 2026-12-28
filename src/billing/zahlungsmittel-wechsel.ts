import { z } from "zod";
import {
  HTTP_BAD_REQUEST,
  HTTP_PAYMENT_REQUIRED,
  MS_PER_SECOND,
  fehler,
  ok,
  type Ergebnis,
  jetztMs,
} from "../utils/eingang.ts";
import { eingerichtetesMittel, zeitplanZuErneuern } from "./abo-entscheidung.ts";
import { unbezahlteWechselrechnung, type LaufendesAbo, type Rechnung } from "./abo-lage.ts";
import { faelligeRechnungen, gebuchtesAbo, type AboLeser } from "./abo-stand.ts";
import {
  antwortZurZahlung,
  befundAus,
  koennteNeuesMittelBelasten,
  type AuftragsErgebnis,
  type RechnungsBefund,
} from "./rechnung-ergebnis.ts";
import { schreibeStarterZeitplan, type ZeitplanSchreiber } from "./starter-vormerken.ts";

const BETRAG_NICHT_ANGEKUENDIGT = "amount_not_announced";

const NEUE_EINRICHTUNG = z.object({ client_secret: z.string().min(1) });

type Config = Parameters<typeof zeitplanZuErneuern>[1];

const jetztS = (): number => jetztMs() / MS_PER_SECOND;

export interface ZahlungsmittelSchreiber extends ZeitplanSchreiber {
  retrieveInvoice: (invoiceId: string) => Promise<unknown>;
  createSetupIntent: (customerId: string) => Promise<unknown>;
  retrieveSetupIntent: (setupIntentId: string) => Promise<unknown>;
  setSubscriptionPaymentMethod: (
    subscriptionId: string,
    paymentMethodId: string,
  ) => Promise<unknown>;
  voidInvoice: (invoiceId: string) => Promise<unknown>;
  listCustomerInvoices: AboLeser["listCustomerInvoices"];
  payInvoice: (invoiceId: string, paymentMethodId: string) => Promise<unknown>;
}

interface Uebernahme {
  tenant: string;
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
  const rechnung = unbezahlteWechselrechnung(laufend);
  if (!rechnung) return;
  try {
    await billing.voidInvoice(rechnung);
  } catch (err) {
    if (koennteNeuesMittelBelasten(befundAus(await billing.retrieveInvoice(rechnung)))) throw err;
  }
}

async function zeitplanNeuSchreiben(
  { billing, config, neuLesen }: Uebernahme,
  zahlungsmittel: string,
): Promise<Ergebnis<null>> {
  const frisch = await neuLesen();
  if (!frisch) throw new Error("Abo nach dem Zahlungsmittelwechsel nicht lesbar");
  const zeitplan = zeitplanZuErneuern(frisch, config, jetztS());
  if (!zeitplan.ok) return zeitplan;
  if (zeitplan.wert) await schreibeStarterZeitplan({ billing, config, laufend: frisch });
  else await billing.setSubscriptionPaymentMethod(frisch.stand.aboKennung, zahlungsmittel);
  return ok(null);
}

async function rechnungBezahlen(
  { tenant, billing }: Uebernahme,
  rechnung: string,
  zahlungsmittel: string,
): Promise<RechnungsBefund> {
  try {
    await billing.payInvoice(rechnung, zahlungsmittel);
  } catch (err) {
    const status: unknown = Reflect.get(Object(err), "providerStatus");
    if (status !== HTTP_PAYMENT_REQUIRED && status !== HTTP_BAD_REQUEST) throw err;
    const grund = err instanceof Error ? err.message : String(err);
    console.error(`[abo-auftrag] Zahlung abgelehnt tenant=${tenant}: ${grund}`);
  }
  return befundAus(await billing.retrieveInvoice(rechnung));
}

async function rechnungenBezahlen(
  uebernahme: Uebernahme,
  faellige: Rechnung[],
  zahlungsmittel: string,
): Promise<AuftragsErgebnis> {
  for (const { id } of faellige.toSorted((links, rechts) => links.created - rechts.created)) {
    const befund = await rechnungBezahlen(uebernahme, id, zahlungsmittel);
    if (befund.art !== "bezahlt" && befund.art !== "storniert") return antwortZurZahlung(befund);
  }
  return ok({ status: "done" });
}

export async function zahlungsmittelUebernehmen(
  uebernahme: Uebernahme,
  { setupIntentId, announcedCents }: { setupIntentId: string; announcedCents: number },
): Promise<AuftragsErgebnis> {
  const { billing, config, kunde, laufend } = uebernahme;
  const mittel = eingerichtetesMittel(await billing.retrieveSetupIntent(setupIntentId), kunde);
  if (!mittel.ok) return mittel;
  const zahlungsmittel = mittel.wert;
  const zeitplan = zeitplanZuErneuern(laufend, config, jetztS());
  if (!zeitplan.ok) return zeitplan;
  const faellige = await faelligeRechnungen(billing, kunde, laufend);
  const faelligeCents = faellige.reduce((summe, rechnung) => summe + rechnung.amount_remaining, 0);
  if (faelligeCents > announcedCents) return fehler(BETRAG_NICHT_ANGEKUENDIGT);
  await offenenWechselStornieren(uebernahme);
  await billing.setSubscriptionPaymentMethod(laufend.stand.aboKennung, zahlungsmittel);
  if (zeitplan.wert) {
    const geschrieben = await zeitplanNeuSchreiben(uebernahme, zahlungsmittel);
    if (!geschrieben.ok) return geschrieben;
  }
  return rechnungenBezahlen(uebernahme, faellige, zahlungsmittel);
}
