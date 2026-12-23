import { makeMemoryQueue, makeProvisioningOrchestrator, resolveProvisionRetry } from "../../src/nummern/eingang.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";

const HOCH = 100;

export function anstossImProbelauf(store, { maxNumbers = HOCH, maxNumbersPerTenant = HOCH } = {}) {
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({ ...OHNE_EL_ZUGANG, paymentEnabled: false, provisioningEnabled: false, maxNumbers, maxNumbersPerTenant }),
    queue: makeMemoryQueue(),
    billing: {},
    metering: { recordDueNumberMonthMeters: async () => ({ faellig: 0, gebucht: 0, ohnePreis: 0, fehler: 0 }) },
    numberProvisioning: () => ({}),
    handleProvisionJob: async () => ({}),
    resolveProvisionRetry,
    audit: () => {},
    recordProvisioningJob: () => null,
    markProvisioningJob: () => null,
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber: () => null,
  });
  return (tenantId) => orchestrator.triggerTenantProvisioning(tenantId);
}
