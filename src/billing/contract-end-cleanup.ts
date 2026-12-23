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

type Store = object & {
  tenantSubscription: (tenantId: string) => Promise<{ zustand?: string | null | undefined }>;
  setContractEndCleanupPending: (tenantId: string, pending: { numberReleasePending: boolean }) => Promise<unknown>;
  tenantsPendingContractEndCleanup: () => Promise<{ id: string }[]>;
  kundendatenNachVertragsendeLoeschen: (tage: number) => Promise<string[]>;
}

interface NumberProvisioner {
  releaseNumber: (providerNumberId: string | null | undefined) => Promise<unknown>;
}

interface ReleaseAudit {
  record: (entry: { actorSub: string; tenantId: string | null; action: string; detail: string }) => unknown;
}

interface ReleaseLogger {
  log: (message: string) => void;
  warn: (message: string) => void;
}

interface SipRegistrar {
  removeRegistration: (providerAgentPhoneNumberId: string) => Promise<unknown>;
}

interface NummernFreigabe {
  gebeFehlgeschlageneNummernFrei: (store: Store, tenantId: string) => Promise<void>;
  releaseTenantNumbersOnErase: (aufruf: {
    store: Store;
    provisioner: NumberProvisioner;
    audit: ReleaseAudit;
    logger: ReleaseLogger;
    sipRegistrar?: SipRegistrar | null | undefined;
  } & { tenantId: string }) => Promise<{ aborted: number }>;
}

interface CleanupDeps {
  store: Store;
  numberProvisioner: NumberProvisioner | null | undefined;
  nummernFreigabe: NummernFreigabe | null | undefined;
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
  const zustand = (await store.tenantSubscription(tenantId)).zustand;
  if (zustand !== KUNDENZUSTAND.BEENDET) {
    logger.warn(`[contract-end] uebersprungen tenant=${tenantId} zustand=${String(zustand)}`);
    await store.setContractEndCleanupPending(tenantId, { numberReleasePending: false });
    return { numberReleasePending: false };
  }
  let numberReleasePending = true;
  try {
    if (numberProvisioner && nummernFreigabe) {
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
      const fehlt = numberProvisioner ? "keine Nummern-Freigabe" : "kein Nummern-Provisioner";
      logger.warn(`[contract-end] ${fehlt} injiziert - Freigabe offen tenant=${tenantId}`);
    }
  } catch (err) {
    logger.warn(`[contract-end] Nummern-Freigabe fehlgeschlagen tenant=${tenantId}: ${fehlerText(err)}`);
  }

  await store.setContractEndCleanupPending(tenantId, { numberReleasePending });
  return { numberReleasePending };
}

async function kundendatenLoeschen({
  store,
  auditStore,
  logger,
  aufbewahrungTage,
}: Pick<CleanupDeps, "store" | "auditStore" | "logger"> & { aufbewahrungTage: number }): Promise<void> {
  for (const tenantId of await store.kundendatenNachVertragsendeLoeschen(aufbewahrungTage)) {
    logger.log(`[contract-end] Kundendaten geloescht tenant=${tenantId}`);
    await auditStore.record({ tenantId, action: "contract_end_data_erased", detail: `tage=${String(aufbewahrungTage)}` });
  }
}

export async function runContractEndCleanupSweep({
  store,
  numberProvisioner,
  nummernFreigabe,
  auditStore,
  logger = console,
  sipRegistrar,
  aufbewahrungTage = 0,
}: Omit<CleanupDeps, "logger"> & { logger?: Logger; aufbewahrungTage?: number }): Promise<{ attempted: number }> {
  const pending = await store.tenantsPendingContractEndCleanup();
  for (const tenant of pending) {
    try {
      await attemptContractEndCleanup({
        store,
        numberProvisioner,
        nummernFreigabe,
        auditStore,
        logger,
        tenantId: tenant.id,
        sipRegistrar,
      });
    } catch (err) {
      logger.warn(`[contract-end] Aufraeumen fehlgeschlagen tenant=${tenant.id}: ${fehlerText(err)}`);
    }
  }
  if (aufbewahrungTage > 0) await kundendatenLoeschen({ store, auditStore, logger, aufbewahrungTage });
  return { attempted: pending.length };
}
