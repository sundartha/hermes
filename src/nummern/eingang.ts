import { anrufdaten } from "../anrufdaten/eingang.ts";
import type { AbgleichAbhaengigkeiten } from "../billing/eingang.ts";
import { kundendaten } from "../kundendaten/eingang.ts";
import {
  eigeneKennung,
  leseVerbindung,
  schreibVerbindung,
  withStoreLock,
} from "../store/eingang.ts";
import { macheErsatzAnfordern } from "./ersatz-anfordern.ts";
import { macheNummernAblage, type NummernAblage, type Speicherzugang } from "./nummern-ablage.ts";
import { macheNummernLesen } from "./nummern-lesen.ts";
import { macheNummernSchreiben } from "./nummern-schreiben.ts";
import { macheNummernkaufAblage, type Kaufzugang, type NummernkaufAblage } from "./nummernkauf-ablage.ts";
import { macheNummernkaufAnspruch } from "./nummernkauf-anspruch.ts";
import { macheNummernkaufSchreiben } from "./nummernkauf-schreiben.ts";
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

interface Zugang extends Verbindungen, Speicherzugang {
  kundendaten: Speicherzugang["kundendaten"] & Kaufzugang["kundendaten"];
  eigeneKennung: () => Promise<string>;
  fristMs?: number | undefined;
}

export function macheNummerndaten({
  lesend,
  schreibend,
  kundendaten,
  eigeneKennung,
  fristMs,
  bewachteAnrufe,
  numberHasActiveCall,
  withStoreLock,
}: Zugang): PlattformNutzung & NummernAblage & NummernkaufAblage {
  const plattformNutzung = machePlattformNutzung({ lesend, schreibend });
  const lesen = macheNummernLesen({ lesend, fristMs });
  const schreiben = macheNummernSchreiben({ schreibend, eigeneKennung });
  const ablage = macheNummernAblage({
    kundendaten,
    lesen,
    schreiben,
    ersatzAnfordern: macheErsatzAnfordern(schreibend).ersatzAnfordern,
    bewachteAnrufe,
    numberHasActiveCall,
    withStoreLock,
    plattformBindungenLesen: plattformNutzung.plattformBindungenLesen,
    eigenePlattformBindungenSchliessen: plattformNutzung.eigenePlattformBindungenSchliessen,
  });
  const kauf = macheNummernkaufAblage({
    kundendaten,
    lesen,
    schreiben,
    anspruch: macheNummernkaufAnspruch(schreibend),
    kaufschritte: macheNummernkaufSchreiben(schreibend),
  });
  return {
    plattformBindungenLesen: plattformNutzung.plattformBindungenLesen,
    plattformBindungenAbgleichen: plattformNutzung.plattformBindungenAbgleichen,
    eigenePlattformBindungenSchliessen: plattformNutzung.eigenePlattformBindungenSchliessen,
    nummernbildVon: ablage.nummernbildVon,
    alleNummern: ablage.alleNummern,
    aktiveNummerVorhanden: ablage.aktiveNummerVorhanden,
    nummernVorhanden: ablage.nummernVorhanden,
    startBestand: ablage.startBestand,
    ersatzSpurEintragen: ablage.ersatzSpurEintragen,
    ersatzSpurEntfernen: ablage.ersatzSpurEntfernen,
    seedBootstrapNumber: ablage.seedBootstrapNumber,
    bootstrapTenant: ablage.bootstrapTenant,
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
  eigeneKennung,
  bewachteAnrufe: anrufdaten.bewachteAnrufe,
  numberHasActiveCall: anrufdaten.numberHasActiveCall,
  withStoreLock,
});
