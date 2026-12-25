import { HTTP_BAD_REQUEST, HTTP_PAYMENT_REQUIRED } from "../utils/http.ts";
import { MS_PER_SECOND } from "../utils/timer.ts";
import { fehler, ok } from "../utils/ergebnis.ts";
import { jetztMs } from "../utils/zeitquelle.ts";
import { aboAbgleichen, type AbgleichAbhaengigkeiten } from "./abo-abgleich.ts";
import {
  endetMitDerPeriode,
  gebuchtesAbo,
  unbezahlteWechselrechnung,
  vorgemerkterWechsel,
  type AboLeser,
  type LaufendesAbo,
} from "./abo-stand.ts";
import { nacheinanderJeSchluessel } from "./abrechnungs-sperre.ts";
import { KUNDENZUSTAND } from "./kundenzustand.ts";
import { proWechselAus, vormerkungAmLaufendenPro, type ProWechsel } from "./pro-wechsel.ts";
import {
  antwortZurZahlung,
  rechnungsBefund,
  ZAHLUNG_GESCHEITERT,
  type AuftragsErgebnis,
  type RechnungsBefund,
  type RechnungsLeser,
} from "./rechnung-ergebnis.ts";
import { tarifZuPreis } from "./subscribe.ts";
import {
  schreibeStarterZeitplan,
  starterVorgemerkt,
  type ZeitplanSchreiber,
} from "./starter-vormerken.ts";
import {
  zahlungsmittelUebernehmen,
  type ZahlungsmittelSchreiber,
} from "./zahlungsmittel-wechsel.ts";

const NICHT_VERFUEGBAR = "billing_unavailable";
const WECHSEL_NICHT_MOEGLICH = "upgrade_not_possible";
const WECHSEL_ABGELEHNT = "upgrade_rejected";
const VORSCHAU_ABGELAUFEN = "preview_expired";
const SCHON_IM_TARIF = "already_on_plan";
const HERABSTUFEN_NICHT_MOEGLICH = "downgrade_not_possible";
const KUENDIGUNG_UNGESEHEN = "cancellation_pending";

const VORSCHAU_GILT_S = 900;

const PRO_AUFTRAG_MERKMAL = "pro_auftrag";
const MIT_KUENDIGUNG = "gekuendigt";
const OHNE_KUENDIGUNG = "laufend";

type Kuendigungsfelder =
  { cancel_at_period_end: "true" | "false" } | { cancel_at: ""; proration_behavior: "none" };

export interface AboSchreiber
  extends AboLeser, RechnungsLeser, ZeitplanSchreiber, ZahlungsmittelSchreiber {
  setSubscriptionMetadata: (
    subscriptionId: string,
    merkmale: Record<string, string>,
  ) => Promise<unknown>;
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
}

interface ProAuftrag {
  prorationDate: number;
  liftsCancellation: boolean;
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
  config: Dienste["config"];
  kunde: string;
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

async function kuendigen(lage: Lage): Promise<AuftragsErgebnis> {
  let { laufend } = lage;
  if (laufend.abo.schedule || !endetMitDerPeriode(laufend.stand)) {
    laufend = await ohneZeitplan(lage);
    await lage.billing.setSubscriptionCancellation(laufend.stand.aboKennung, {
      cancel_at_period_end: "true",
    });
  }
  const rechnung = unbezahlteWechselrechnung(laufend);
  if (rechnung) await rechnungStornieren(lage, rechnung);
  return ERLEDIGT;
}

async function vormerkungenAufheben(lage: Lage): Promise<AuftragsErgebnis> {
  const { stand, abo } = await ohneZeitplan(lage);
  if (!lage.laufend.stand.kuendigungVorgemerkt) return ERLEDIGT;
  await lage.billing.setSubscriptionCancellation(
    stand.aboKennung,
    abo.cancel_at_period_end
      ? { cancel_at_period_end: "false" }
      : { cancel_at: "", proration_behavior: "none" },
  );
  return ERLEDIGT;
}

function gemerkterProAuftrag({ abo }: LaufendesAbo) {
  const [zeitpunkt, kuendigung] = abo.metadata[PRO_AUFTRAG_MERKMAL]?.split(":") ?? [];
  return { zeitpunkt: Number(zeitpunkt), mitKuendigung: kuendigung === MIT_KUENDIGUNG };
}

function proAuftragMerken(
  { billing, laufend }: Lage,
  prorationDate: number,
  kuendigungStand: boolean,
): Promise<unknown> {
  const kuendigung = kuendigungStand ? MIT_KUENDIGUNG : OHNE_KUENDIGUNG;
  return billing.setSubscriptionMetadata(laufend.stand.aboKennung, {
    [PRO_AUFTRAG_MERKMAL]: `${String(prorationDate)}:${kuendigung}`,
  });
}

async function zuruecknehmen(lage: Lage): Promise<AuftragsErgebnis> {
  const ergebnis = lage.laufend.stand.kuendigungVorgemerkt
    ? await vormerkungenAufheben(lage)
    : ERLEDIGT;
  const { zeitpunkt, mitKuendigung } = gemerkterProAuftrag(lage.laufend);
  if (mitKuendigung) await proAuftragMerken(lage, zeitpunkt, false);
  return ergebnis;
}

async function aufhebenUndMerken(lage: Lage, prorationDate: number): Promise<AuftragsErgebnis> {
  const ergebnis = await vormerkungenAufheben(lage);
  await proAuftragMerken(lage, prorationDate, false);
  return ergebnis;
}

async function alteKuendigungAufheben(
  lage: Lage,
  prorationDate: number,
  standBeimErstenAuftrag: boolean,
): Promise<AuftragsErgebnis> {
  if (!standBeimErstenAuftrag) return ERLEDIGT;
  if (lage.laufend.stand.kuendigungVorgemerkt) return aufhebenUndMerken(lage, prorationDate);
  await proAuftragMerken(lage, prorationDate, false);
  return ERLEDIGT;
}

const kuendigungUngesehen = ({ stand }: LaufendesAbo, hebtKuendigungAuf: boolean): boolean =>
  stand.kuendigungVorgemerkt && !hebtKuendigungAuf;

async function proBleibt(
  lage: Lage,
  { prorationDate, liftsCancellation }: ProAuftrag,
): Promise<AuftragsErgebnis> {
  const vorgemerkt = vormerkungAmLaufendenPro(lage.laufend, lage.config);
  if (!vorgemerkt.ok) return vorgemerkt;
  const gemerkt = gemerkterProAuftrag(lage.laufend);
  if (gemerkt.zeitpunkt === prorationDate)
    return alteKuendigungAufheben(lage, prorationDate, gemerkt.mitKuendigung);
  if (kuendigungUngesehen(lage.laufend, liftsCancellation)) return fehler(KUENDIGUNG_UNGESEHEN);
  return vorgemerkt.wert ? aufhebenUndMerken(lage, prorationDate) : ERLEDIGT;
}

async function zahlungUnterwegs({ billing, laufend }: Lage): Promise<boolean> {
  const rechnung = unbezahlteWechselrechnung(laufend);
  if (!rechnung) return false;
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
  if (befund.art === "abgelehnt") await rechnungStornieren(lage, rechnung);
  return antwortZurZahlung(befund);
}

async function ausgangDesWechsels(
  lage: Lage,
  prorationDate: number,
  kuendigungStand: boolean,
): Promise<AuftragsErgebnis> {
  const frisch = await lage.neuLesen();
  if (!frisch) throw new Error("Abo nach dem Tarifwechsel nicht lesbar");
  if (frisch.stand.planSlug === "business")
    return alteKuendigungAufheben({ ...lage, laufend: frisch }, prorationDate, kuendigungStand);
  const { latest_invoice: rechnung } = frisch.abo;
  if (!rechnung) throw new Error("Tarifwechsel ohne Rechnung");
  return folgeDesBefunds(lage, await rechnungsBefund(lage.billing, rechnung), rechnung);
}

async function umstellen(
  lage: Lage,
  wechsel: ProWechsel,
  prorationDate: number,
): Promise<AuftragsErgebnis> {
  const kuendigungStand = lage.laufend.stand.kuendigungVorgemerkt;
  await proAuftragMerken(lage, prorationDate, kuendigungStand);
  await ohneZeitplan(lage);
  try {
    await lage.billing.changeSubscriptionPlan({ ...wechsel, prorationDate });
  } catch (err) {
    const status: unknown = Reflect.get(Object(err), "providerStatus");
    if (status !== HTTP_PAYMENT_REQUIRED && status !== HTTP_BAD_REQUEST) throw err;
    const grund = err instanceof Error ? err.message : String(err);
    console.error(`[abo-auftrag] Tarifwechsel abgelehnt tenant=${lage.tenant}: ${grund}`);
    return fehler(status === HTTP_PAYMENT_REQUIRED ? ZAHLUNG_GESCHEITERT : WECHSEL_ABGELEHNT);
  }
  return ausgangDesWechsels(lage, prorationDate, kuendigungStand);
}

async function wechselnZuPro(lage: Lage, auftrag: ProAuftrag): Promise<AuftragsErgebnis> {
  const { prorationDate, liftsCancellation } = auftrag;
  if (lage.laufend.stand.planSlug === "business") return proBleibt(lage, auftrag);
  const wechsel = proWechselAus(lage.laufend.stand, lage.config);
  if (!wechsel) return fehler(WECHSEL_NICHT_MOEGLICH);
  if (await zahlungUnterwegs(lage)) return LAEUFT_NOCH;
  if (!vorschauGilt(lage.laufend, prorationDate)) return fehler(VORSCHAU_ABGELAUFEN);
  if (kuendigungUngesehen(lage.laufend, liftsCancellation)) return fehler(KUENDIGUNG_UNGESEHEN);
  return umstellen(lage, wechsel, prorationDate);
}

async function proWechselAbbrechen({ billing, laufend }: Lage): Promise<AuftragsErgebnis> {
  if (laufend.stand.planSlug !== "starter") return fehler(SCHON_IM_TARIF);
  const rechnung = unbezahlteWechselrechnung(laufend);
  if (rechnung) await billing.voidInvoice(rechnung);
  return ERLEDIGT;
}

async function starterVormerkungLoesen(lage: Lage): Promise<AuftragsErgebnis> {
  if (lage.laufend.stand.planSlug !== "business") return fehler(SCHON_IM_TARIF);
  const wechsel = vorgemerkterWechsel(lage.laufend, tarifZuPreis(lage.config));
  if (!wechsel.ok) return wechsel;
  if (wechsel.wert) await ohneZeitplan(lage);
  return ERLEDIGT;
}

function hindernisFuerStarter(laufend: LaufendesAbo, hebtKuendigungAuf: boolean): string | null {
  const { stand } = laufend;
  if (stand.planSlug === "starter") return SCHON_IM_TARIF;
  if (stand.ergebnis !== KUNDENZUSTAND.AKTIV || !stand.postenKennung)
    return HERABSTUFEN_NICHT_MOEGLICH;
  return kuendigungUngesehen(laufend, hebtKuendigungAuf) ? KUENDIGUNG_UNGESEHEN : null;
}

async function wechselnZuStarter(
  lage: Lage,
  hebtKuendigungAuf: boolean,
): Promise<AuftragsErgebnis> {
  const { billing, config, laufend, tenant } = lage;
  const hindernis = hindernisFuerStarter(laufend, hebtKuendigungAuf);
  if (hindernis) return fehler(hindernis);
  const schon = starterVorgemerkt(laufend, config);
  if (!schon.ok) return schon;
  if (schon.wert) return ERLEDIGT;
  await schreibeStarterZeitplan({ billing, config, laufend });
  const frisch = await lage.neuLesen();
  const gilt = frisch && starterVorgemerkt(frisch, config);
  if (!gilt?.ok || !gilt.wert)
    throw new Error(`Starter nach dem Zeitplan nicht vorgemerkt tenant=${tenant}`);
  return ERLEDIGT;
}

export type AboAuftrag =
  | { art: "cancel" | "resume" | "keep_pro" | "abort_upgrade" }
  | { art: "downgrade"; liftsCancellation: boolean }
  | ({ art: "upgrade" } & ProAuftrag)
  | { art: "payment_method"; setupIntentId: string; announcedCents: number };

function erledige(auftrag: AboAuftrag, lage: Lage): Promise<AuftragsErgebnis> {
  if (auftrag.art === "payment_method") return zahlungsmittelUebernehmen(lage, auftrag);
  if (auftrag.art === "upgrade") return wechselnZuPro(lage, auftrag);
  if (auftrag.art === "downgrade") return wechselnZuStarter(lage, auftrag.liftsCancellation);
  if (auftrag.art === "keep_pro") return starterVormerkungLoesen(lage);
  if (auftrag.art === "abort_upgrade") return proWechselAbbrechen(lage);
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
    billing,
    config,
    kunde: gelesen.wert.kunde,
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
