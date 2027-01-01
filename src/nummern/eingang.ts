import { anrufdaten } from "../anrufdaten/eingang.ts";
import type { AbgleichAbhaengigkeiten } from "../billing/eingang.ts";
import { kundendaten } from "../kundendaten/eingang.ts";
import {
  leseVerbindung,
  nummernkaufSql,
  nummernSql,
  schreibVerbindung,
  withStoreLock,
} from "../store/eingang.js";
import { macheNummernAblage, type NummernAblage, type Speicherzugang } from "./nummern-ablage.ts";
import { macheNummernkaufAblage, type Kaufzugang, type NummernkaufAblage } from "./nummernkauf-ablage.ts";
import { machePlattformNutzung, type PlattformNutzung, type Verbindungen } from "./plattform-nutzung.ts";
import { gebeFehlgeschlageneNummernFrei, releaseTenantNumbersOnErase } from "./release-reconcile.ts";

export { provisionNumber } from "./onboarding.ts";
export { requestNumberForPaidTenant, resolveProvisionRetry } from "./provision-trigger.ts";
export { searchParamsForCountry } from "./provisioning-geo.ts";
export { createQueue } from "./queue/registry.ts";
export { makeMemoryQueue } from "./queue/adapters/memory/queue.ts";
export { loeschtaktBefund } from "./queue/takt-pruefung.ts";
export { runNummerntausch } from "./nummerntausch.ts";
export { makeProvisioningOrchestrator } from "./provisioning-orchestrator.ts";
export { handleProvisionJob } from "./provisioning.ts";

export { nummernOhneKonto, runNummernAbgleich } from "./nummern-abgleich.ts";

export { elevenlabsNummern } from "./nummern-port.ts";
export { ausgangsTrunkKoerper, hatUnserenAusgang, traegtAusgang } from "./ausgangs-trunk.ts";
export {
  belegAusAbruffehler,
  belegeInboundTrunk,
  makeTrunkSweep,
  SONDE_MAX_ENDUNGEN,
  SWEEP_PARALLEL,
  TRUNK_BELEG,
  trunkSweepHindernis,
} from "./inbound-trunk-beleg.ts";
export {
  fehlendeZugangsdaten,
  inboundTrunkKoerper,
  inboundTrunkSchreibenErlaubt,
  inboundTrunkSchreiberWennErlaubt,
  inventarSchnappschuss,
  makeElSipRegistrar,
  makeInboundTrunkSchreiber,
  REGISTRIERUNG_KLASSE,
  registrierungenMitNummer,
  registrierungsKlasse,
  sipRegistrarWennAktiv,
} from "./nummern-registrierung.ts";

export { releaseTenantNumbersOnErase };

export const nummernFreigabe = {
  gebeFehlgeschlageneNummernFrei,
  releaseTenantNumbersOnErase,
} satisfies NonNullable<AbgleichAbhaengigkeiten["deps"]["nummernFreigabe"]>;

export function macheNummerndaten({
  lesend,
  schreibend,
  kundendaten,
  nummernSql,
  nummernkaufSql,
  bewachteAnrufe,
  numberHasActiveCall,
  withStoreLock,
}: Verbindungen & Speicherzugang & Kaufzugang): PlattformNutzung & NummernAblage & NummernkaufAblage {
  const plattformNutzung = machePlattformNutzung({ lesend, schreibend });
  const ablage = macheNummernAblage({
    kundendaten,
    nummernSql,
    nummernkaufSql,
    bewachteAnrufe,
    numberHasActiveCall,
    withStoreLock,
    plattformBindungenLesen: plattformNutzung.plattformBindungenLesen,
    eigenePlattformBindungenSchliessen: plattformNutzung.eigenePlattformBindungenSchliessen,
  });
  const kauf = macheNummernkaufAblage({ kundendaten, nummernSql, nummernkaufSql });
  return {
    plattformBindungenLesen: plattformNutzung.plattformBindungenLesen,
    plattformBindungenAbgleichen: plattformNutzung.plattformBindungenAbgleichen,
    eigenePlattformBindungenSchliessen: plattformNutzung.eigenePlattformBindungenSchliessen,
    numberRecordByE164: ablage.numberRecordByE164,
    aktiveNummerVon: ablage.aktiveNummerVon,
    aktiveNummern: ablage.aktiveNummern,
    nummernsicht: ablage.nummernsicht,
    kaufbild: ablage.kaufbild,
    nummerntauschKandidaten: ablage.nummerntauschKandidaten,
    ersatzAnfordern: ablage.ersatzAnfordern,
    registrierungEintragen: ablage.registrierungEintragen,
    freigabeBild: ablage.freigabeBild,
    nummerBelegt: ablage.nummerBelegt,
    nummerFreigeben: ablage.nummerFreigeben,
    trunkBelegSetzen: ablage.trunkBelegSetzen,
    trunkBelegLoeschen: ablage.trunkBelegLoeschen,
    holdKandidaten: ablage.holdKandidaten,
    kaufstand: kauf.kaufstand,
    kaufBeanspruchen: kauf.kaufBeanspruchen,
    kaufFreigeben: kauf.kaufFreigeben,
    preisMerken: kauf.preisMerken,
    nummerAktivieren: kauf.nummerAktivieren,
    nummerScheitern: kauf.nummerScheitern,
    auftragMarkieren: kauf.auftragMarkieren,
    legeAuftragAn: kauf.legeAuftragAn,
    uebernimmAuftrag: kauf.uebernimmAuftrag,
    ladeFremdeOffeneAuftraege: kauf.ladeFremdeOffeneAuftraege,
    mandantenMitHaengenderNummer: kauf.mandantenMitHaengenderNummer,
    aktiveKundenOhneNummer: kauf.aktiveKundenOhneNummer,
    bekannteNummern: kauf.bekannteNummern,
    legeNummerAn: kauf.legeNummerAn,
    meldeKundenAn: kauf.meldeKundenAn,
  };
}

export const nummerndaten = macheNummerndaten({
  lesend: leseVerbindung,
  schreibend: schreibVerbindung,
  kundendaten,
  nummernSql,
  nummernkaufSql,
  bewachteAnrufe: anrufdaten.bewachteAnrufe,
  numberHasActiveCall: anrufdaten.numberHasActiveCall,
  withStoreLock,
});
