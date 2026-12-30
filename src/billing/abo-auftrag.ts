import {
  HTTP_BAD_REQUEST,
  HTTP_PAYMENT_REQUIRED,
  MS_PER_SECOND,
  fehler,
  ok,
  jetztMs,
} from "../utils/eingang.ts";
import { aboAbgleichen, type AbgleichAbhaengigkeiten } from "./abo-abgleich.ts";
import {
  auftragsMerkmal,
  felderZumZuruecknehmen,
  gemerkterAuftrag,
  hindernisFuerHerabstufung,
  istVorgemerkt,
  hochstufungAus,
  kuendigungUngesehen,
  KUENDIGUNG_UNGESEHEN,
  mussGekuendigtWerden,
  SCHON_IM_TARIF,
  schrittImLaufendenTarif,
  schrittZurAltenKuendigung,
  vorgemerkteHerabstufung,
  vormerkungZuLoesen,
  vorschauGilt,
  type Aufhebungsschritt,
  type Gutschrift,
  type Herabstufung,
  type Hochstufung,
  type Kuendigungsfelder,
  type Tarifwechsel,
} from "./abo-entscheidung.ts";
import { unbezahlteWechselrechnung, type LaufendesAbo } from "./abo-lage.ts";
import { gebuchtesAbo, type AboLeser } from "./abo-stand.ts";
import { nacheinanderJeSchluessel } from "./abrechnungs-sperre.ts";
import {
  antwortZurZahlung,
  befundAus,
  mussStorniertWerden,
  zahlungUnterwegs,
  ZAHLUNG_GESCHEITERT,
  type AuftragsErgebnis,
  type RechnungsBefund,
} from "./rechnung-ergebnis.ts";
import { gutschriftFuer, type GutschriftAbhaengigkeiten } from "./wechselgutschrift-lesen.ts";
import { gespraechLaeuft } from "./restminuten-lesen.ts";
import { zahlungAbschliessen } from "./rechnung-bezahlen.ts";
import { schreibeHerabstufung, type ZeitplanSchreiber } from "./herabstufung-vormerken.ts";
import {
  zahlungsmittelUebernehmen,
  type ZahlungsmittelSchreiber,
} from "./zahlungsmittel-wechsel.ts";

const NICHT_VERFUEGBAR = "billing_unavailable";
const WECHSEL_ABGELEHNT = "upgrade_rejected";
const VORSCHAU_ABGELAUFEN = "preview_expired";
const GESPRAECH_LAEUFT = "call_in_progress";

export interface AboSchreiber
  extends AboLeser, ZeitplanSchreiber, ZahlungsmittelSchreiber {
  setSubscriptionMetadata: (
    subscriptionId: string,
    merkmale: Record<string, string>,
  ) => Promise<unknown>;
  changeSubscriptionPlan: (
    wechsel: Tarifwechsel & { gutschrift: Gutschrift; prorationDate: number },
  ) => Promise<unknown>;
  setSubscriptionCancellation: (
    subscriptionId: string,
    felder: Kuendigungsfelder,
  ) => Promise<unknown>;
  releaseSubscriptionSchedule: (scheduleId: string) => Promise<unknown>;
}

type Dienste = AbgleichAbhaengigkeiten["deps"] & Pick<GutschriftAbhaengigkeiten, "store" | "config"> & { billing: AboSchreiber };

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
  if (mussGekuendigtWerden(laufend)) {
    laufend = await ohneZeitplan(lage);
    await lage.billing.setSubscriptionCancellation(laufend.stand.aboKennung, {
      cancel_at_period_end: "true",
    });
  }
  const rechnung = unbezahlteWechselrechnung(laufend);
  if (rechnung) await rechnungStornieren(lage, rechnung);
  return ERLEDIGT;
}

async function vormerkungenAufheben(lage: Lage): Promise<void> {
  const laufend = await ohneZeitplan(lage);
  if (!lage.laufend.stand.kuendigungVorgemerkt) return;
  await lage.billing.setSubscriptionCancellation(
    laufend.stand.aboKennung,
    felderZumZuruecknehmen(laufend),
  );
}

function auftragMerken(
  { billing, laufend }: Lage,
  prorationDate: number,
  kuendigungStand: boolean,
): Promise<unknown> {
  return billing.setSubscriptionMetadata(
    laufend.stand.aboKennung,
    auftragsMerkmal(prorationDate, kuendigungStand),
  );
}

async function zuruecknehmen(lage: Lage): Promise<AuftragsErgebnis> {
  if (lage.laufend.stand.kuendigungVorgemerkt) await vormerkungenAufheben(lage);
  const { zeitpunkt, mitKuendigung } = gemerkterAuftrag(lage.laufend);
  if (mitKuendigung) await auftragMerken(lage, zeitpunkt, false);
  return ERLEDIGT;
}

async function schrittAusfuehren(
  lage: Lage,
  schritt: Aufhebungsschritt,
  prorationDate: number,
): Promise<AuftragsErgebnis> {
  if (schritt === "nichts") return ERLEDIGT;
  if (schritt === "aufheben") await vormerkungenAufheben(lage);
  await auftragMerken(lage, prorationDate, false);
  return ERLEDIGT;
}

async function laufenderTarifBleibt(lage: Lage, auftrag: Hochstufung): Promise<AuftragsErgebnis> {
  const { laufend, config } = lage;
  const jetzt = jetztMs() / MS_PER_SECOND;
  const schritt = schrittImLaufendenTarif({ laufend, auftrag, config, jetzt });
  return schritt.ok ? schrittAusfuehren(lage, schritt.wert, auftrag.prorationDate) : schritt;
}

async function wechselWirdBezahlt({ billing, laufend }: Lage): Promise<boolean> {
  const rechnung = unbezahlteWechselrechnung(laufend);
  if (!rechnung) return false;
  return zahlungUnterwegs(befundAus(await billing.retrieveInvoice(rechnung)));
}

async function folgeDesBefunds(
  lage: Lage,
  befund: RechnungsBefund,
  rechnung: string,
): Promise<AuftragsErgebnis> {
  if (mussStorniertWerden(befund)) await rechnungStornieren(lage, rechnung);
  return antwortZurZahlung(befund);
}

async function aboNachWechsel({ neuLesen }: Lage): Promise<LaufendesAbo> {
  const frisch = await neuLesen();
  if (!frisch) throw new Error("Abo nach dem Tarifwechsel nicht lesbar");
  return frisch;
}

async function ausgangDesWechsels(
  lage: Lage,
  { plan, prorationDate }: Hochstufung,
  kuendigungStand: boolean,
): Promise<AuftragsErgebnis> {
  let frisch = await aboNachWechsel(lage);
  if (frisch.stand.planSlug !== plan) {
    const { latest_invoice: rechnung } = frisch.abo;
    if (!rechnung) throw new Error("Tarifwechsel ohne Rechnung");
    const befund = await zahlungAbschliessen(lage, rechnung);
    if (befund.art !== "bezahlt") return folgeDesBefunds(lage, befund, rechnung);
    frisch = await aboNachWechsel(lage);
    if (frisch.stand.planSlug !== plan) return LAEUFT_NOCH;
  }
  const schritt = schrittZurAltenKuendigung(frisch, kuendigungStand);
  return schrittAusfuehren({ ...lage, laufend: frisch }, schritt, prorationDate);
}

async function umstellen(
  lage: Lage,
  wechsel: Tarifwechsel & { gutschrift: Gutschrift },
  auftrag: Hochstufung,
): Promise<AuftragsErgebnis> {
  const { prorationDate } = auftrag;
  const kuendigungStand = lage.laufend.stand.kuendigungVorgemerkt;
  await auftragMerken(lage, prorationDate, kuendigungStand);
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
  return ausgangDesWechsels(lage, auftrag, kuendigungStand);
}

async function hochstufen(lage: Lage, auftrag: Hochstufung): Promise<AuftragsErgebnis> {
  const { plan, prorationDate, liftsCancellation, creditCents } = auftrag;
  const { laufend, config, kunde, store, tenant: tenantId } = lage;
  if (laufend.stand.planSlug === plan) return laufenderTarifBleibt(lage, auftrag);
  const jetzt = Math.floor(jetztMs() / MS_PER_SECOND);
  const wechsel = hochstufungAus({ laufend, plan, config, jetzt });
  if (!wechsel.ok) return wechsel;
  if (await wechselWirdBezahlt(lage)) return LAEUFT_NOCH;
  const [{ current_period_start: periodenBeginn }] = laufend.abo.items.data;
  if (!vorschauGilt({ prorationDate, periodenBeginn, jetzt })) return fehler(VORSCHAU_ABGELAUFEN);
  if (kuendigungUngesehen(laufend, liftsCancellation)) return fehler(KUENDIGUNG_UNGESEHEN);
  if (await gespraechLaeuft({ store, tenantId })) return fehler(GESPRAECH_LAEUFT);
  const gutschrift = await gutschriftFuer(lage, { laufend, kunde, prorationDate });
  if (!gutschrift.ok) return gutschrift;
  if (gutschrift.wert.cents !== creditCents) return fehler(VORSCHAU_ABGELAUFEN);
  return umstellen(lage, { ...wechsel.wert, gutschrift: gutschrift.wert }, auftrag);
}

async function hochstufungAbbrechen({ billing, laufend }: Lage, plan: string): Promise<AuftragsErgebnis> {
  if (laufend.stand.planSlug === plan) return fehler(SCHON_IM_TARIF);
  const rechnung = unbezahlteWechselrechnung(laufend);
  if (rechnung) await billing.voidInvoice(rechnung);
  return ERLEDIGT;
}

async function beimTarifBleiben(lage: Lage, plan: string): Promise<AuftragsErgebnis> {
  const { laufend, config } = lage;
  const zuLoesen = vormerkungZuLoesen({ laufend, plan, config, jetzt: jetztMs() / MS_PER_SECOND });
  if (!zuLoesen.ok) return zuLoesen;
  if (zuLoesen.wert) await ohneZeitplan(lage);
  return ERLEDIGT;
}

async function herabstufen(lage: Lage, auftrag: Herabstufung): Promise<AuftragsErgebnis> {
  const { billing, config, laufend, tenant } = lage;
  const { plan } = auftrag;
  const hindernis = hindernisFuerHerabstufung(laufend, auftrag);
  if (hindernis) return fehler(hindernis);
  const schon = vorgemerkteHerabstufung(laufend, config, jetztMs() / MS_PER_SECOND);
  if (!schon.ok) return schon;
  if (schon.wert === plan) return ERLEDIGT;
  await schreibeHerabstufung({ billing, config, laufend, plan });
  const frisch = await lage.neuLesen();
  if (!istVorgemerkt({ laufend: frisch, plan, config, jetzt: jetztMs() / MS_PER_SECOND }))
    throw new Error(`Tarif ${plan} nach dem Zeitplan nicht vorgemerkt tenant=${tenant}`);
  return ERLEDIGT;
}

export type AboAuftrag =
  | { art: "cancel" | "resume" }
  | { art: "keep_pro" | "abort_upgrade"; plan: string }
  | ({ art: "downgrade" } & Herabstufung)
  | ({ art: "upgrade" } & Hochstufung)
  | { art: "payment_method"; setupIntentId: string; announcedCents: number };

function erledige(auftrag: AboAuftrag, lage: Lage): Promise<AuftragsErgebnis> {
  if (auftrag.art === "payment_method") return zahlungsmittelUebernehmen(lage, auftrag);
  if (auftrag.art === "upgrade") return hochstufen(lage, auftrag);
  if (auftrag.art === "downgrade") return herabstufen(lage, auftrag);
  if (auftrag.art === "keep_pro") return beimTarifBleiben(lage, auftrag.plan);
  if (auftrag.art === "abort_upgrade") return hochstufungAbbrechen(lage, auftrag.plan);
  return auftrag.art === "cancel" ? kuendigen(lage) : zuruecknehmen(lage);
}

async function ausfuehren(
  auftrag: AboAuftrag,
  { tenant, customerId, dienste }: Anfrage,
): Promise<AuftragsErgebnis> {
  const { store, billing, config } = dienste;
  const lesen = () => gebuchtesAbo({ billing, config, customerId });
  const gelesen = await lesen();
  if (!gelesen.ok) return gelesen;
  const neuLesen = async () => {
    const frisch = await lesen();
    return frisch.ok ? frisch.wert : null;
  };
  return erledige(auftrag, {
    tenant,
    store,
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
