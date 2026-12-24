import { fehler, ok, type Ergebnis } from "../utils/ergebnis.ts";
import { aboAbgleichen, type AbgleichAbhaengigkeiten } from "./abo-abgleich.ts";
import { endetMitDerPeriode, laufendesAbo, type AboLeser, type LaufendesAbo } from "./abo-stand.ts";
import { nacheinanderJeSchluessel } from "./abrechnungs-sperre.ts";

const KEIN_KUNDE = "no_customer";
const KEIN_ABO = "no_subscription";
const NICHT_VERFUEGBAR = "billing_unavailable";

type Kuendigungsfelder = { cancel_at_period_end: "true" | "false" } | { cancel_at: ""; proration_behavior: "none" };

export interface AboSchreiber extends AboLeser {
  setSubscriptionCancellation: (subscriptionId: string, felder: Kuendigungsfelder) => Promise<unknown>;
  releaseSubscriptionSchedule: (scheduleId: string) => Promise<unknown>;
  voidInvoice: (invoiceId: string) => Promise<unknown>;
}

type Dienste = AbgleichAbhaengigkeiten["deps"] & { billing: AboSchreiber };

interface Anfrage {
  tenant: string;
  customerId: string | null | undefined;
  dienste: Dienste;
}

interface Lage {
  tenant: string;
  billing: AboSchreiber;
  laufend: LaufendesAbo;
  neuLesen: () => Promise<LaufendesAbo | null>;
}

async function ohneZeitplan({ billing, laufend, neuLesen }: Lage): Promise<LaufendesAbo> {
  const { schedule } = laufend.abo;
  if (!schedule) return laufend;
  try {
    await billing.releaseSubscriptionSchedule(schedule.id);
    return laufend;
  } catch (err) {
    const frisch = await neuLesen();
    if (!frisch || frisch.abo.schedule) throw err;
    return frisch;
  }
}

async function offenenWechselStornieren({ tenant, billing, laufend }: Lage): Promise<void> {
  const { pending_update: offen, latest_invoice: rechnung } = laufend.abo;
  if (!offen || !rechnung) return;
  try {
    await billing.voidInvoice(rechnung);
  } catch (err) {
    const grund = err instanceof Error ? err.message : String(err);
    console.error(`[abo-auftrag] Wechselrechnung nicht storniert tenant=${tenant}: ${grund}`);
  }
}

async function kuendigen(lage: Lage): Promise<void> {
  if (!endetMitDerPeriode(lage.laufend.stand)) {
    const { stand } = await ohneZeitplan(lage);
    await lage.billing.setSubscriptionCancellation(stand.aboKennung, { cancel_at_period_end: "true" });
  }
  await offenenWechselStornieren(lage);
}

async function zuruecknehmen(lage: Lage): Promise<void> {
  if (!lage.laufend.stand.kuendigungVorgemerkt) return;
  const { stand, abo } = await ohneZeitplan(lage);
  await lage.billing.setSubscriptionCancellation(
    stand.aboKennung,
    abo.cancel_at_period_end ? { cancel_at_period_end: "false" } : { cancel_at: "", proration_behavior: "none" },
  );
}

const AUFTRAEGE = { cancel: kuendigen, resume: zuruecknehmen };

export type AboAuftrag = keyof typeof AUFTRAEGE;

async function ausfuehren(auftrag: AboAuftrag, { tenant, customerId, dienste }: Anfrage): Promise<Ergebnis<{ status: "done" }>> {
  if (!customerId) return fehler(KEIN_KUNDE);
  const { billing, config } = dienste;
  const lesen = () => laufendesAbo({ billing, config, customerId });
  const gelesen = await lesen();
  if (!gelesen.ok) return gelesen;
  if (!gelesen.wert) return fehler(KEIN_ABO);
  const neuLesen = async () => {
    const frisch = await lesen();
    return frisch.ok ? frisch.wert : null;
  };
  await AUFTRAEGE[auftrag]({ tenant, billing, laufend: gelesen.wert, neuLesen });
  return ok({ status: "done" });
}

async function abgleichNachAuftrag({ tenant, dienste }: Anfrage): Promise<void> {
  try {
    await aboAbgleichen({ tenant, deps: dienste });
  } catch (err) {
    const grund = err instanceof Error ? err.message : String(err);
    console.error(`[abo-auftrag] Abgleich fehlgeschlagen tenant=${tenant}: ${grund}`);
  }
}

export async function aboAuftragAusfuehren(auftrag: AboAuftrag, anfrage: Anfrage): Promise<Ergebnis<{ status: "done" }>> {
  const { tenant, dienste } = anfrage;
  let ausgang: string = NICHT_VERFUEGBAR;
  try {
    const ergebnis = await nacheinanderJeSchluessel(dienste.store, `abo-auftrag:${tenant}`, () => ausfuehren(auftrag, anfrage));
    ausgang = ergebnis.ok ? ergebnis.wert.status : ergebnis.fehler;
    return ergebnis;
  } finally {
    await abgleichNachAuftrag(anfrage);
    dienste.audit?.(`self_service_subscription_${auftrag}`, dienste.req, `tenant=${tenant} outcome=${ausgang}`);
  }
}
