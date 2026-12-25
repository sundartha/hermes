import { HTTP_BAD_REQUEST, HTTP_PAYMENT_REQUIRED } from "../utils/http.ts";
import { MS_PER_SECOND } from "../utils/timer.ts";
import { fehler, ok, type Ergebnis } from "../utils/ergebnis.ts";
import { jetztMs } from "../utils/zeitquelle.ts";
import { aboAbgleichen, type AbgleichAbhaengigkeiten } from "./abo-abgleich.ts";
import { endetMitDerPeriode, gebuchtesAbo, type AboLeser, type LaufendesAbo } from "./abo-stand.ts";
import { nacheinanderJeSchluessel } from "./abrechnungs-sperre.ts";
import { proWechselAus, vormerkungAmLaufendenPro, type ProWechsel } from "./pro-wechsel.ts";
import { rechnungsBefund, type RechnungsBefund, type RechnungsLeser } from "./rechnung-ergebnis.ts";

const NICHT_VERFUEGBAR = "billing_unavailable";
const WECHSEL_NICHT_MOEGLICH = "upgrade_not_possible";
const WECHSEL_ABGELEHNT = "upgrade_rejected";
const VORSCHAU_ABGELAUFEN = "preview_expired";
export const ZAHLUNG_GESCHEITERT = "payment_failed";

const VORSCHAU_GILT_S = 900;

type Kuendigungsfelder =
  { cancel_at_period_end: "true" | "false" } | { cancel_at: ""; proration_behavior: "none" };

export interface AboSchreiber extends AboLeser, RechnungsLeser {
  changeSubscriptionPlan: (wechsel: {
    abo: string;
    posten: string;
    preis: string;
    prorationDate: number;
  }) => Promise<unknown>;
  setSubscriptionCancellation: (
    subscriptionId: string,
    felder: Kuendigungsfelder,
  ) => Promise<unknown>;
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
  store: Dienste["store"];
  billing: AboSchreiber;
  config: Dienste["config"];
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

async function rechnungStornieren({ tenant, billing }: Lage, rechnung: string): Promise<void> {
  try {
    await billing.voidInvoice(rechnung);
  } catch (err) {
    const grund = err instanceof Error ? err.message : String(err);
    console.error(`[abo-auftrag] Wechselrechnung nicht storniert tenant=${tenant}: ${grund}`);
  }
}

const ERLEDIGT = ok({ status: "done" } as const);
const LAEUFT_NOCH = ok({ status: "processing" } as const);

type AuftragsErgebnis =
  | typeof ERLEDIGT
  | typeof LAEUFT_NOCH
  | Ergebnis<{ status: "requires_action"; clientSecret: string }>;

async function kuendigen(lage: Lage): Promise<AuftragsErgebnis> {
  let { laufend } = lage;
  if (!endetMitDerPeriode(laufend.stand)) {
    laufend = await ohneZeitplan(lage);
    await lage.billing.setSubscriptionCancellation(laufend.stand.aboKennung, {
      cancel_at_period_end: "true",
    });
  }
  const { pending_update: offen, latest_invoice: rechnung } = laufend.abo;
  if (offen && rechnung) await rechnungStornieren(lage, rechnung);
  return ERLEDIGT;
}

async function vormerkungenAufheben(
  lage: Lage,
  beimWechselZuPro = false,
): Promise<AuftragsErgebnis> {
  const { stand, abo } = await ohneZeitplan(lage);
  if (!stand.kuendigungVorgemerkt) return ERLEDIGT;
  await lage.billing.setSubscriptionCancellation(
    stand.aboKennung,
    abo.cancel_at_period_end
      ? { cancel_at_period_end: "false" }
      : { cancel_at: "", proration_behavior: "none" },
  );
  if (beimWechselZuPro) {
    await lage.store.kundenmailVerwerfen({
      thema: "kuendigung",
      aboKennung: stand.aboKennung,
      jetzt: new Date(jetztMs()),
    });
    await lage.store.setTenantSubscription(lage.tenant, {
      zustand: stand.ergebnis,
      subscriptionId: stand.aboKennung,
      cancelAtPeriodEnd: false,
      endetAm: null,
    });
  }
  return ERLEDIGT;
}

async function zuruecknehmen(lage: Lage): Promise<AuftragsErgebnis> {
  return lage.laufend.stand.kuendigungVorgemerkt ? vormerkungenAufheben(lage) : ERLEDIGT;
}

async function proBleibt(lage: Lage): Promise<AuftragsErgebnis> {
  const vorgemerkt = vormerkungAmLaufendenPro(lage.laufend, lage.config);
  if (!vorgemerkt.ok) return vorgemerkt;
  return vorgemerkt.wert ? vormerkungenAufheben(lage, true) : ERLEDIGT;
}

async function zahlungUnterwegs({ billing, laufend }: Lage): Promise<boolean> {
  const { pending_update: offen, latest_invoice: rechnung } = laufend.abo;
  if (!offen || !rechnung) return false;
  const { art } = await rechnungsBefund(billing, rechnung);
  return art === "laeuft" || art === "bezahlt";
}

function vorschauGilt({ abo }: LaufendesAbo, prorationDate: number): boolean {
  const jetzt = Math.floor(jetztMs() / MS_PER_SECOND);
  const [{ current_period_start: periodenBeginn }] = abo.items.data;
  return (
    prorationDate <= jetzt &&
    prorationDate >= jetzt - VORSCHAU_GILT_S &&
    prorationDate >= periodenBeginn
  );
}

async function folgeDesBefunds(
  lage: Lage,
  befund: RechnungsBefund,
  rechnung: string,
): Promise<AuftragsErgebnis> {
  if (befund.art === "freigabe")
    return ok({ status: "requires_action", clientSecret: befund.clientSecret });
  if (befund.art === "bezahlt" || befund.art === "laeuft") return LAEUFT_NOCH;
  if (befund.art === "abgelehnt") await rechnungStornieren(lage, rechnung);
  return fehler(ZAHLUNG_GESCHEITERT);
}

async function ausgangDesWechsels(lage: Lage): Promise<AuftragsErgebnis> {
  const frisch = await lage.neuLesen();
  if (!frisch) throw new Error("Abo nach dem Tarifwechsel nicht lesbar");
  if (frisch.stand.planSlug === "business") {
    const kuendigungStandVorDemAuftrag = lage.laufend.stand.kuendigungVorgemerkt;
    return kuendigungStandVorDemAuftrag
      ? vormerkungenAufheben({ ...lage, laufend: frisch }, true)
      : ERLEDIGT;
  }
  const { latest_invoice: rechnung } = frisch.abo;
  if (!rechnung) throw new Error("Tarifwechsel ohne Rechnung");
  return folgeDesBefunds(lage, await rechnungsBefund(lage.billing, rechnung), rechnung);
}

async function umstellen(
  lage: Lage,
  wechsel: ProWechsel,
  prorationDate: number,
): Promise<AuftragsErgebnis> {
  try {
    await lage.billing.changeSubscriptionPlan({ ...wechsel, prorationDate });
  } catch (err) {
    const status: unknown = Reflect.get(Object(err), "providerStatus");
    if (status !== HTTP_PAYMENT_REQUIRED && status !== HTTP_BAD_REQUEST) throw err;
    const grund = err instanceof Error ? err.message : String(err);
    console.error(`[abo-auftrag] Tarifwechsel abgelehnt tenant=${lage.tenant}: ${grund}`);
    return fehler(status === HTTP_PAYMENT_REQUIRED ? ZAHLUNG_GESCHEITERT : WECHSEL_ABGELEHNT);
  }
  return ausgangDesWechsels(lage);
}

async function wechselnZuPro(lage: Lage, prorationDate: number): Promise<AuftragsErgebnis> {
  if (lage.laufend.stand.planSlug === "business") return proBleibt(lage);
  const wechsel = proWechselAus(lage.laufend.stand, lage.config);
  if (!wechsel) return fehler(WECHSEL_NICHT_MOEGLICH);
  if (await zahlungUnterwegs(lage)) return LAEUFT_NOCH;
  if (!vorschauGilt(lage.laufend, prorationDate)) return fehler(VORSCHAU_ABGELAUFEN);
  await ohneZeitplan(lage);
  return umstellen(lage, wechsel, prorationDate);
}

export type AboAuftrag = { art: "cancel" | "resume" } | { art: "upgrade"; prorationDate: number };

function erledige(auftrag: AboAuftrag, lage: Lage): Promise<AuftragsErgebnis> {
  if (auftrag.art === "upgrade") return wechselnZuPro(lage, auftrag.prorationDate);
  return auftrag.art === "cancel" ? kuendigen(lage) : zuruecknehmen(lage);
}

async function ausfuehren(
  auftrag: AboAuftrag,
  { tenant, customerId, dienste }: Anfrage,
): Promise<AuftragsErgebnis> {
  const { billing, config } = dienste;
  const lesen = () => gebuchtesAbo({ billing, config, customerId });
  const gelesen = await lesen();
  if (!gelesen.ok) return gelesen;
  const neuLesen = async () => {
    const frisch = await lesen();
    return frisch.ok ? frisch.wert : null;
  };
  return erledige(auftrag, {
    tenant,
    store: dienste.store,
    billing,
    config,
    laufend: gelesen.wert,
    neuLesen,
  });
}

async function abgleichNachAuftrag({ tenant, dienste }: Anfrage): Promise<void> {
  try {
    await aboAbgleichen({ tenant, deps: dienste });
  } catch (err) {
    const grund = err instanceof Error ? err.message : String(err);
    console.error(`[abo-auftrag] Abgleich fehlgeschlagen tenant=${tenant}: ${grund}`);
  }
}

export async function aboAuftragAusfuehren(
  auftrag: AboAuftrag,
  anfrage: Anfrage,
): Promise<AuftragsErgebnis> {
  const { tenant, dienste } = anfrage;
  let ausgang: string = NICHT_VERFUEGBAR;
  try {
    const ergebnis = await nacheinanderJeSchluessel(dienste.store, `abo-auftrag:${tenant}`, () =>
      ausfuehren(auftrag, anfrage),
    );
    ausgang = ergebnis.ok ? ergebnis.wert.status : ergebnis.fehler;
    return ergebnis;
  } finally {
    await abgleichNachAuftrag(anfrage);
    dienste.audit?.(
      `self_service_subscription_${auftrag.art}`,
      dienste.req,
      `tenant=${tenant} outcome=${ausgang}`,
    );
  }
}
