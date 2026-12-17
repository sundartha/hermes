import { KUNDENZUSTAND } from "../begriffe/abrechnung.ts";
import { gebeFehlgeschlageneNummernFrei, releaseTenantNumbersOnErase } from "../release-reconcile.ts";
import type { ReleaseProvisioner, ReleaseSipRegistrar, ReleaseStore } from "../release-reconcile.ts";
import { fehlerText } from "../utils/fehler-text.ts";

type Logger = Console;

interface AuditStore {
  record: (entry: {
    actorSub?: string;
    tenantId: string | null;
    action: string;
    detail: string | null;
  }) => Promise<unknown>;
}

interface Store extends ReleaseStore {
  tenantSubscription: (tenantId: string) => { zustand?: string | null | undefined };
  setContractEndCleanupPending: (tenantId: string, pending: { numberReleasePending: boolean }) => unknown;
  tenantsPendingContractEndCleanup: () => { id: string }[];
}

type NumberProvisioner = ReleaseProvisioner;
type SipRegistrar = ReleaseSipRegistrar;

interface CleanupDeps {
  store: Store;
  numberProvisioner: NumberProvisioner | null | undefined;
  auditStore: AuditStore;
  logger: Logger;
  sipRegistrar?: SipRegistrar | undefined;
}

export async function attemptContractEndCleanup({
  store,
  numberProvisioner,
  auditStore = { record: () => Promise.resolve() },
  logger = console,
  tenantId,
  sipRegistrar,
}: Omit<CleanupDeps, "auditStore" | "logger"> & {
  auditStore?: AuditStore;
  logger?: Logger;
  tenantId: string;
}): Promise<{ numberReleasePending: boolean }> {
  const zustand = store.tenantSubscription(tenantId).zustand;
  if (zustand !== KUNDENZUSTAND.BEENDET) {
    logger.warn(`[contract-end] uebersprungen tenant=${tenantId} zustand=${String(zustand)}`);
    await store.setContractEndCleanupPending(tenantId, { numberReleasePending: false });
    return { numberReleasePending: false };
  }
  let numberReleasePending = true;
  try {
    if (numberProvisioner) {
      await gebeFehlgeschlageneNummernFrei(store, tenantId);
      const { aborted } = await releaseTenantNumbersOnErase({
        store,
        provisioner: numberProvisioner,
        audit: auditStore,
        logger,
        tenantId,
        sipRegistrar,
      });
      numberReleasePending = aborted > 0;
    } else {
      logger.warn(`[contract-end] kein Nummern-Provisioner injiziert - Freigabe offen tenant=${tenantId}`);
    }
  } catch (err) {
    logger.warn(`[contract-end] Nummern-Freigabe fehlgeschlagen tenant=${tenantId}: ${fehlerText(err)}`);
  }

  await store.setContractEndCleanupPending(tenantId, { numberReleasePending });
  return { numberReleasePending };
}

export async function runContractEndCleanupSweep({
  store,
  numberProvisioner,
  auditStore,
  logger = console,
  sipRegistrar,
}: Omit<CleanupDeps, "logger"> & { logger?: Logger }): Promise<{ attempted: number }> {
  const pending = store.tenantsPendingContractEndCleanup();
  for (const tenant of pending) {
    await attemptContractEndCleanup({
      store,
      numberProvisioner,
      auditStore,
      logger,
      tenantId: tenant.id,
      sipRegistrar,
    });
  }
  return { attempted: pending.length };
}
