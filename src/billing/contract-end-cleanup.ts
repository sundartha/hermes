import { KUNDENZUSTAND } from "../begriffe/abrechnung.ts";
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

interface Store {
  tenantSubscription: (tenantId: string) => { zustand?: string | null | undefined };
  setContractEndCleanupPending: (tenantId: string, pending: { numberReleasePending: boolean }) => unknown;
  tenantsPendingContractEndCleanup: () => { id: string }[];
  load: () => object;
  save: () => unknown;
  withStoreLock: <T>(fn: () => T) => Promise<T>;
  bewachteAnrufe?: (() => unknown) | undefined;
  nummernSichern?: ((tenantId: string) => Promise<unknown>) | undefined;
  numberHasActiveCall?: ((e164: string | null) => Promise<boolean>) | undefined;
  plattformBindungenNachladen?: (() => Promise<unknown>) | undefined;
  plattformBindungenSchreiben?: (() => Promise<unknown>) | undefined;
}

interface NumberProvisioner {
  releaseNumber: (providerNumberId: string | null | undefined) => Promise<unknown>;
}

interface SipRegistrar {
  removeRegistration: (providerAgentPhoneNumberId: string) => Promise<unknown>;
}

interface NummernFreigabe {
  gebeFehlgeschlageneNummernFrei: (store: Store, tenantId: string) => Promise<void>;
  releaseTenantNumbersOnErase: (aufruf: {
    store: Store;
    provisioner: NumberProvisioner;
    audit: AuditStore;
    logger: Logger;
    tenantId: string;
    sipRegistrar?: SipRegistrar | undefined;
  }) => Promise<{ aborted: number }>;
}

interface CleanupDeps {
  store: Store;
  numberProvisioner: NumberProvisioner | null | undefined;
  nummernFreigabe?: NummernFreigabe | undefined;
  auditStore: AuditStore;
  logger: Logger;
  sipRegistrar?: SipRegistrar | undefined;
}

export async function attemptContractEndCleanup({
  store,
  numberProvisioner,
  nummernFreigabe,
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
    if (numberProvisioner && !nummernFreigabe) {
      logger.warn(`[contract-end] keine Nummern-Freigabe injiziert - Freigabe offen tenant=${tenantId}`);
    } else if (numberProvisioner && nummernFreigabe) {
      await nummernFreigabe.gebeFehlgeschlageneNummernFrei(store, tenantId);
      const { aborted } = await nummernFreigabe.releaseTenantNumbersOnErase({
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
  nummernFreigabe,
  auditStore,
  logger = console,
  sipRegistrar,
}: Omit<CleanupDeps, "logger"> & { logger?: Logger }): Promise<{ attempted: number }> {
  const pending = store.tenantsPendingContractEndCleanup();
  for (const tenant of pending) {
    await attemptContractEndCleanup({
      store,
      numberProvisioner,
      nummernFreigabe,
      auditStore,
      logger,
      tenantId: tenant.id,
      sipRegistrar,
    });
  }
  return { attempted: pending.length };
}
