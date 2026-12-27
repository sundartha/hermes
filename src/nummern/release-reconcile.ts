import { findNumber, numberBusyReason, speicherBereiche, tenantNumbersForErase } from "../store/eingang.js";
import { NUMBER_STATUS } from "../begriffe/eingang.ts";
import { fehlerText } from "../utils/eingang.ts";

type ReleaseNumber = Parameters<typeof numberBusyReason>[1];

interface NummernFreigabeBereich {
  freigabeBild: (tenantId: string) => Promise<Parameters<typeof tenantNumbersForErase>[0] & Parameters<typeof numberBusyReason>[0]>;
  nummerBelegt: (e164: string | null) => Promise<boolean>;
  nummerFreigeben: (number: ReleaseNumber) => Promise<unknown>;
}

export type ReleaseStore = object;

function nummernVon(store: ReleaseStore): NummernFreigabeBereich {
  const bereiche: { nummern: NummernFreigabeBereich } = speicherBereiche(store);
  return bereiche.nummern;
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

async function stillReleasable(store: ReleaseStore, number: ReleaseNumber) {
  const nummern = nummernVon(store);
  try {
    const bild = await nummern.freigabeBild(number.tenantId);
    const num = findNumber(bild, number.id);
    if (num?.status !== NUMBER_STATUS.ACTIVE) return false;
    if (numberBusyReason(bild, num, { forTenantId: num.tenantId })) return false;
    return !(await nummern.nummerBelegt(num.e164));
  } catch {
    return false;
  }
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
  if (!(await stillReleasable(store, number)))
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
    await nummernVon(store).nummerFreigeben(number);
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
  const nummern = nummernVon(store);
  const bild = await nummern.freigabeBild(tenantId);
  const betroffene = bild.numbers.filter((number) => number.tenantId === tenantId && number.status === NUMBER_STATUS.FAILED);
  for (const number of betroffene) {
    const grund = numberBusyReason(bild, number);
    if (grund) throw new Error(`Nummer ${number.id} ist belegt: ${grund}`);
    await nummern.nummerFreigeben(number);
  }
}

export async function releaseTenantNumbersOnErase({
  store,
  provisioner,
  audit,
  logger = console,
  tenantId,
  sipRegistrar,
}: ReleaseDeps & { tenantId: string }): Promise<{ released: number; aborted: number }> {
  const { release, hold } = tenantNumbersForErase(await nummernVon(store).freigabeBild(tenantId), tenantId);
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
