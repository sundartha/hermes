import type { AbgleichAbhaengigkeiten } from "../billing/abo-abgleich.ts";
import { gebeFehlgeschlageneNummernFrei, releaseTenantNumbersOnErase } from "./release-reconcile.ts";

export { provisionNumber } from "./onboarding.ts";
export { requestNumberForPaidTenant, resolveProvisionRetry } from "./provision-trigger.ts";
export { searchParamsForCountry } from "./provisioning-geo.ts";
export { createQueue } from "./queue/registry.ts";
export { makeMemoryQueue } from "./queue/adapters/memory/queue.ts";
export { loeschtaktBefund } from "./queue/takt-pruefung.ts";
export { runNummerntausch, starteNummerntausch } from "./nummerntausch.ts";
export { makeProvisioningOrchestrator } from "./provisioning-orchestrator.ts";
export { handleProvisionJob } from "./provisioning.ts";

export { runNummernAbgleich } from "./nummern-abgleich.ts";

export { releaseTenantNumbersOnErase };

export const nummernFreigabe = {
  gebeFehlgeschlageneNummernFrei,
  releaseTenantNumbersOnErase,
} satisfies NonNullable<AbgleichAbhaengigkeiten["deps"]["nummernFreigabe"]>;
