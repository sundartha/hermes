import type { AbgleichAbhaengigkeiten } from "../billing/eingang.ts";
import { leseVerbindung, schreibVerbindung } from "../store/eingang.js";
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

export function macheNummerndaten({ lesend, schreibend }: Verbindungen): PlattformNutzung {
  const plattformNutzung = machePlattformNutzung({ lesend, schreibend });
  return {
    plattformBindungenLesen: plattformNutzung.plattformBindungenLesen,
    plattformBindungenAbgleichen: plattformNutzung.plattformBindungenAbgleichen,
    eigenePlattformBindungenSchliessen: plattformNutzung.eigenePlattformBindungenSchliessen,
  };
}

export const nummerndaten = macheNummerndaten({ lesend: leseVerbindung, schreibend: schreibVerbindung });
