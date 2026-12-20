import type { AbgleichAbhaengigkeiten } from "../billing/abo-abgleich.ts";
import { gebeFehlgeschlageneNummernFrei, releaseTenantNumbersOnErase } from "../release-reconcile.ts";

export { provisionNumber } from "../onboarding.ts";
export { searchParamsForCountry } from "../telephony/provisioning-geo.ts";
export { createQueue } from "../queue/registry.ts";
export { makeMemoryQueue } from "../queue/adapters/memory/queue.ts";
export { loeschtaktBefund } from "../queue/takt-pruefung.ts";
export { runNummerntausch, starteNummerntausch } from "../worker/nummerntausch.ts";
export { makeProvisioningOrchestrator } from "../worker/provisioning-orchestrator.ts";
export { handleProvisionJob } from "../worker/provisioning.ts";

export { runNummernAbgleich } from "../billing/nummern-abgleich.ts";

export { releaseTenantNumbersOnErase };

export const nummernFreigabe = {
  gebeFehlgeschlageneNummernFrei,
  releaseTenantNumbersOnErase,
} satisfies NonNullable<AbgleichAbhaengigkeiten["deps"]["nummernFreigabe"]>;
