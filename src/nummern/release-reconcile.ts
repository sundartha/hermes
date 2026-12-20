import {
  findNumber,
  releaseNumber,
  numberBusyReason,
  unbindOwnPlatformBindings,
  tenantNumbersForErase,
} from "../store.js";
import { NUMBER_STATUS } from "../begriffe/nummern.ts";
import { fehlerText } from "../utils/fehler-text.ts";

type ReleaseNumber = Parameters<typeof numberBusyReason>[1];
type ReleaseState = Parameters<typeof releaseNumber>[0] & Parameters<typeof tenantNumbersForErase>[0];

export interface ReleaseStore {
  load: () => ReleaseState;
  bewachteAnrufe?: (() => ReleaseState["calls"]) | undefined;
  save: () => unknown;
  nummernSichern?: ((tenantId: string) => Promise<unknown>) | undefined;
  withStoreLock: <T>(fn: () => T) => Promise<T>;
  numberHasActiveCall?: ((e164: string | null) => Promise<boolean>) | undefined;
  plattformBindungenNachladen?: (() => Promise<unknown>) | undefined;
  plattformBindungenSchreiben?: (() => Promise<unknown>) | undefined;
}

function mitBewachtenAnrufen(store: ReleaseStore): ReleaseState {
  const state = store.load();
  return store.bewachteAnrufe ? { ...state, calls: store.bewachteAnrufe() } : state;
}

export interface ReleaseProvisioner {
  releaseNumber: (providerNumberId: string | null | undefined) => Promise<unknown>;
}

interface ReleaseAudit {
  record: (entry: { actorSub: string; tenantId: string | null; action: string; detail: string }) => unknown;
}

export interface ReleaseSipRegistrar {
  removeRegistration: (providerAgentPhoneNumberId: string) => Promise<unknown>;
}

interface ReleaseLogger {
  log: (message: string) => void;
  warn: (message: string) => void;
}

interface ReleaseDeps {
  store: ReleaseStore;
  provisioner: ReleaseProvisioner;
  audit: ReleaseAudit;
  logger?: ReleaseLogger;
  sipRegistrar?: ReleaseSipRegistrar | null | undefined;
}

type ReleaseDepsMitLogger = ReleaseDeps & { logger: ReleaseLogger };

const PROVIDER_NOT_FOUND = 404;
const ERASE_ACTOR = "system:erase-release";
const AUDIT_ACTION = Object.freeze({
  RELEASED: "did_released",
  ABORTED: "did_release_aborted",
});
const ABORT_REASON = Object.freeze({
  PROVIDER_ERROR: "provider_error",
  RECHECK_VOR_DELETE: "recheck_vor_delete",
  STORE_MUTATION_NACH_DELETE: "store_mutation_nach_delete",
});

function recordDidAudit(
  audit: ReleaseAudit,
  { actor, tenantId, action, detail }: { actor: string; tenantId: string | null; action: string; detail: string },
) {
  return audit.record({ actorSub: actor, tenantId, action, detail });
}

function providerStatus(err: unknown): unknown {
  return typeof err === "object" && err !== null && "providerStatus" in err ? err.providerStatus : undefined;
}

async function providerReleaseOrGone(provisioner: ReleaseProvisioner, number: ReleaseNumber, logger: ReleaseLogger) {
  try {
    await provisioner.releaseNumber(number.providerNumberId);
    return true;
  } catch (err) {
    if (providerStatus(err) === PROVIDER_NOT_FOUND) {
      logger.warn(`[nummer-freigabe] provider 404 (bereits weg) number=${number.id} -> Store nachziehen`);
      return true;
    }
    logger.warn(`[nummer-freigabe] provider-release fehlgeschlagen number=${number.id}: ${fehlerText(err)}`);
    return false;
  }
}

async function stillReleasableUnderLock(store: ReleaseStore, numberId: string) {
  const number = await store.withStoreLock(async () => {
    await store.plattformBindungenNachladen?.();
    const state = mitBewachtenAnrufen(store);
    const num = findNumber(state, numberId);
    const releasable =
      !!num && num.status === NUMBER_STATUS.ACTIVE && !numberBusyReason(state, num, { forTenantId: num.tenantId });
    return releasable ? num : null;
  });
  if (!number) return false;
  if (!store.numberHasActiveCall) return true;
  return store.numberHasActiveCall(number.e164).then(
    (busy: boolean) => !busy,
    () => false,
  );
}

async function abortRelease({
  audit,
  actor,
  number,
  reason,
  logger,
  message,
}: {
  audit: ReleaseAudit;
  actor: string;
  number: ReleaseNumber;
  reason: string;
  logger: ReleaseLogger;
  message: string;
}) {
  logger.warn(message);
  await recordDidAudit(audit, {
    actor,
    tenantId: number.tenantId,
    action: AUDIT_ACTION.ABORTED,
    detail: `number=${number.id} grund=${reason}`,
  });
  return false;
}

export async function performNumberRelease({
  store,
  provisioner,
  audit,
  logger,
  actor,
  number,
  sipRegistrar,
}: ReleaseDepsMitLogger & { actor: string; number: ReleaseNumber }): Promise<boolean> {
  if (!(await stillReleasableUnderLock(store, number.id)))
    return abortRelease({
      audit, actor, number, logger,
      reason: ABORT_REASON.RECHECK_VOR_DELETE,
      message: `[nummer-freigabe] recheck-abbruch VOR provider-delete number=${number.id}`,
    });
  if (!(await providerReleaseOrGone(provisioner, number, logger)))
    return abortRelease({
      audit, actor, number, logger,
      reason: ABORT_REASON.PROVIDER_ERROR,
      message: `[nummer-freigabe] provider-delete fehlgeschlagen number=${number.id}`,
    });
  if (sipRegistrar && number.providerAgentPhoneNumberId)
    await sipRegistrar.removeRegistration(number.providerAgentPhoneNumberId);
  try {
    await store.withStoreLock(async () => {
      const state = store.load();
      const num = findNumber(state, number.id);
      if (num?.status === NUMBER_STATUS.ACTIVE) {
        const closed = unbindOwnPlatformBindings(state, num);
        try {
          releaseNumber(state, num.id);
        } catch (err) {
          for (const binding of closed) binding.releasedAt = null;
          throw err;
        }
      }
      await store.plattformBindungenSchreiben?.();
      store.save();
      await store.nummernSichern?.(number.tenantId);
    });
  } catch (err) {
    return abortRelease({
      audit, actor, number, logger,
      reason: ABORT_REASON.STORE_MUTATION_NACH_DELETE,
      message: `[nummer-freigabe] store-mutation fehlgeschlagen NACH provider-delete number=${number.id}: ${fehlerText(err)}`,
    });
  }
  logger.log(`[nummer-freigabe] freigegeben number=${number.id} tenant=${number.tenantId}`);
  await recordDidAudit(audit, {
    actor,
    tenantId: number.tenantId,
    action: AUDIT_ACTION.RELEASED,
    detail: `number=${number.id} provider=${String(number.providerNumberId)}`,
  });
  return true;
}

export async function gebeFehlgeschlageneNummernFrei(store: ReleaseStore, tenantId: string): Promise<void> {
  const state = store.load();
  const betroffene = state.numbers.filter((number) => number.tenantId === tenantId && number.status === NUMBER_STATUS.FAILED);
  if (betroffene.length === 0) return;
  await store.withStoreLock(async () => {
    for (const number of betroffene) releaseNumber(store.load(), number.id);
    store.save();
    await store.nummernSichern?.(tenantId);
  });
}

export async function releaseTenantNumbersOnErase({
  store,
  provisioner,
  audit,
  logger = console,
  tenantId,
  sipRegistrar,
}: ReleaseDeps & { tenantId: string }): Promise<{ released: number; aborted: number }> {
  await store.plattformBindungenNachladen?.();
  const { release, hold } = tenantNumbersForErase(mitBewachtenAnrufen(store), tenantId);
  let released = 0;
  let aborted = 0;
  for (const { number, reason } of hold) {
    aborted++;
    logger.warn(`[nummer-freigabe] HOLD number=${number.id} tenant=${tenantId} grund=${reason}`);
    await recordDidAudit(audit, {
      actor: ERASE_ACTOR,
      tenantId,
      action: AUDIT_ACTION.ABORTED,
      detail: `number=${number.id} grund=${reason}`,
    });
  }
  for (const number of release) {
    const ok = await performNumberRelease({
      store, provisioner, audit, logger, actor: ERASE_ACTOR, number, sipRegistrar,
    });
    if (ok) released++;
    else aborted++;
  }
  return { released, aborted };
}
