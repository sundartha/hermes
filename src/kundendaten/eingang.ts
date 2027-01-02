import { leseVerbindung, nachLaufendenSchreibern, schreibVerbindung } from "../store/eingang.ts";
import { macheHandyVerbinden } from "./handy-verbinden.ts";
import { macheKalenderSql } from "./kalender-sql.ts";
import { macheKontoLoeschen, type LoeschAbhaengigkeiten } from "./konto-loeschen.ts";
import { macheKundeSql } from "./kunde-sql.ts";
import { macheMandantSql } from "./mandant-sql.ts";

export { upcomingCalendar } from "./kalender-sql.ts";
export {
  anmeldungHinterlegen,
  kaufBestaetigen,
  kontoAnlegen,
  kontoEmailSetzen,
  kontoEntfernen,
  kontoRolleSetzen,
  kundenstatusSetzen,
  offenesMinutenpaketVermerken,
  stripeKundeEintragen,
} from "./konto-sql.ts";
export {
  anmeldungSetzenFallsLeer,
  kundeAnlegen,
  kundeZurAnmeldungAnlegen,
  stammdatenErgaenzen,
  type Stammdatenergaenzung,
} from "./stammdaten.ts";
export type { Laeufer, Verbindung } from "./verbindung.ts";
export type { PlaetzeUndFristenLoeschen } from "./konto-loeschen.ts";

type Kundendaten = { getCalendar: ReturnType<typeof macheKalenderSql>["liste"] } &
  ReturnType<typeof macheHandyVerbinden> &
  ReturnType<typeof macheKontoLoeschen> &
  ReturnType<typeof macheKundeSql> &
  ReturnType<typeof macheMandantSql>;

interface Speicherzugang extends LoeschAbhaengigkeiten {
  schreibend: typeof schreibVerbindung;
  einstellungenFristMs?: number | undefined;
}

export function macheKundendaten({ lesend, schreibend, nachLaufendenSchreibern, einstellungenFristMs }: Speicherzugang): Kundendaten {
  const handy = macheHandyVerbinden(schreibend);
  const loeschen = macheKontoLoeschen({ lesend, nachLaufendenSchreibern });
  const kunde = macheKundeSql({ runner: lesend, schreiber: schreibend, fristMs: einstellungenFristMs });
  const mandant = macheMandantSql({ runner: lesend, schreiber: schreibend });
  return {
    getCalendar: macheKalenderSql({ runner: lesend }).liste,
    handyFensterOeffnen: handy.handyFensterOeffnen,
    handyAnruferMerken: handy.handyAnruferMerken,
    handyBestaetigen: handy.handyBestaetigen,
    privateNummerLoeschen: handy.privateNummerLoeschen,
    kontoLoeschKandidaten: loeschen.kontoLoeschKandidaten,
    kontoLoeschStand: loeschen.kontoLoeschStand,
    kontoLoeschen: loeschen.kontoLoeschen,
    kunde: kunde.kunde,
    kundeMitAbo: kunde.kundeMitAbo,
    kundeOderRueckfall: kunde.kundeOderRueckfall,
    tenantContext: kunde.tenantContext,
    tenantPrivateNumber: kunde.tenantPrivateNumber,
    resolveProfile: kunde.resolveProfile,
    ensureTenant: kunde.ensureTenant,
    setTenantGeo: kunde.setTenantGeo,
    identitaetSetzenFallsLeer: kunde.identitaetSetzenFallsLeer,
    updateSettings: kunde.updateSettings,
    setProfile: kunde.setProfile,
    deleteProfile: kunde.deleteProfile,
    mandantSperreGelesen: mandant.mandantSperreGelesen,
    kycReached: mandant.kycReached,
    tenantActiveSubscriber: mandant.tenantActiveSubscriber,
    tenantInactive: mandant.tenantInactive,
    tenantSuspendedAt: mandant.tenantSuspendedAt,
    aboGelesen: mandant.aboGelesen,
    tenantSubscription: mandant.tenantSubscription,
    mandantenSperren: mandant.mandantenSperren,
    bestandsKundennummern: mandant.bestandsKundennummern,
    tenantsPendingContractEndCleanup: mandant.tenantsPendingContractEndCleanup,
    findTenantByCustomer: mandant.findTenantByCustomer,
    setKycLevel: mandant.setKycLevel,
    setSuspendedAtIfAbsent: mandant.setSuspendedAtIfAbsent,
    clearSuspendedAt: mandant.clearSuspendedAt,
    setTenantStripe: mandant.setTenantStripe,
    setTenantSubscription: mandant.setTenantSubscription,
    setContractEndCleanupPending: mandant.setContractEndCleanupPending,
    stripeKundeSetzenFallsLeer: mandant.stripeKundeSetzenFallsLeer,
  };
}

export const kundendaten = macheKundendaten({ lesend: leseVerbindung, schreibend: schreibVerbindung, nachLaufendenSchreibern });
