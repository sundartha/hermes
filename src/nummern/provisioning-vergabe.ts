import {
  PROVISION_NUMBER_JOB,
  SKIP_VERMERK_SCHLUESSEL,
  shouldPersistProvisionResult,
} from "../begriffe/nummern-vergabe.ts";
import { PROVISION_REASON } from "../billing/eingang.ts";
import { makeKeyedChainMutex } from "../chain-mutex.ts";
import { NUMBER_STATUS } from "../begriffe/nummern.ts";
import { fehler as ablehnung, ok, type Ergebnis } from "../utils/ergebnis.ts";
import type { Bereitstellung, Nummer, Zustand } from "./provisioning-abgleich.ts";

export interface Auftrag {
  kind: string;
  payload: unknown;
  idempotencyKey: string;
}

export interface JobEingabe {
  numberId: string;
  tenantId: string;
  idempotencyKey: string;
}

export type JobSpur = Ergebnis<{ jobId: string }>;

export interface VergabeNummernkauf {
  legeAuftragAn: (eingabe: JobEingabe & { number: Nummer; jetztIso: string }) => Promise<Bereitstellung | null>;
}

interface Monatsbilanz {
  faellig: number;
  gebucht: number;
  ohnePreis: number;
  fehler: number;
  abgelehnt?: PromiseRejectedResult | undefined;
}

export interface VergabeMessung {
  recordDueNumberMonthMeters: (eingabe: {
    nowIso: string;
    tenantId: string;
    unterSperre: <T>(arbeit: (zustand: Zustand) => T) => Promise<T>;
  }) => Promise<Monatsbilanz>;
  nachzuholendeMandanten: () => string[];
}

export interface Vergabe {
  queueProvisioning: (numberId: string, tenantId: string) => Promise<JobSpur>;
  settleDueNumberMonthMeters: (optionen?: { tenantId?: string | null }) => Promise<{ gebucht: number }>;
}

interface VergabeSpeicher {
  withStoreLock: <T>(arbeit: () => Promise<T> | T) => Promise<T>;
  load: () => Zustand;
  save: () => void;
}

interface VergabeDeps {
  store: VergabeSpeicher;
  bereiche: { nummernkauf: VergabeNummernkauf };
  metering: VergabeMessung;
  findNumber: (zustand: Zustand, numberId: string) => Nummer | null;
  recordProvisioningJob: (zustand: Zustand, eingabe: JobEingabe) => Bereitstellung;
  einreihen: (auftrag: Auftrag) => unknown;
  jetzt: () => number;
}

export function makeProvisioningVergabe({
  store,
  bereiche,
  metering,
  findNumber,
  recordProvisioningJob,
  einreihen,
  jetzt,
}: VergabeDeps): Vergabe {
  async function jobAnlegen(zustand: Zustand, eingabe: JobEingabe) {
    const number = findNumber(zustand, eingabe.numberId);
    if (!number) return recordProvisioningJob(zustand, eingabe);
    const inDatenbank = await bereiche.nummernkauf.legeAuftragAn({
      ...eingabe,
      number,
      jetztIso: new Date(jetzt()).toISOString(),
    });
    if (!inDatenbank) return recordProvisioningJob(zustand, eingabe);
    const vorhanden = zustand.provisioningJobs.find((job) => job.idempotencyKey === eingabe.idempotencyKey);
    if (vorhanden) return vorhanden;
    zustand.provisioningJobs.push(inDatenbank);
    return inDatenbank;
  }

  async function queueProvisioning(numberId: string, tenantId: string): Promise<JobSpur> {
    const idempotencyKey = `provision_${numberId}`;
    return store
      .withStoreLock(async (): Promise<JobSpur> => {
        const zustand = store.load();
        const job = await jobAnlegen(zustand, { numberId, tenantId, idempotencyKey });
        store.save();
        return ok({ jobId: job.id });
      })
      .then(async (res) => {
        await einreihen({ kind: PROVISION_NUMBER_JOB, payload: { numberId, tenantId }, idempotencyKey });
        return res;
      })
      .catch((fehler: unknown): JobSpur => {
        console.error("[provision] Job-Spur fehlgeschlagen:", Reflect.get(Object(fehler), "message"));
        return ablehnung(PROVISION_REASON.PERSIST_ERROR);
      });
  }

  const monatslaufJeMandant = makeKeyedChainMutex();

  function mandantenMitMonatslauf(tenantId: string | null): string[] {
    if (tenantId !== null) return [tenantId];
    const { numbers } = store.load();
    const aktive = numbers.filter((nummer) => nummer.status === NUMBER_STATUS.ACTIVE).map((nummer) => nummer.tenantId);
    return [...new Set([...aktive, ...metering.nachzuholendeMandanten()])];
  }

  async function bucheMonateFuer(tenantId: string, nowIso: string): Promise<Monatsbilanz> {
    try {
      return await monatslaufJeMandant(tenantId, () =>
        metering.recordDueNumberMonthMeters({
          nowIso,
          tenantId,
          unterSperre: (arbeit) => store.withStoreLock(() => arbeit(store.load())),
        }),
      );
    } catch (fehler) {
      console.error("[number-month] Buchung fehlgeschlagen:", Reflect.get(Object(fehler), "message"));
      return { faellig: 0, gebucht: 0, ohnePreis: 0, fehler: 0 };
    }
  }

  async function bucheFaelligeMonate(tenantId: string | null): Promise<Monatsbilanz> {
    try {
      const nowIso = new Date(jetzt()).toISOString();
      const summe: Monatsbilanz = { faellig: 0, gebucht: 0, ohnePreis: 0, fehler: 0 };
      for (const kunde of mandantenMitMonatslauf(tenantId)) {
        const bilanz = await bucheMonateFuer(kunde, nowIso);
        summe.faellig += bilanz.faellig;
        summe.gebucht += bilanz.gebucht;
        summe.ohnePreis += bilanz.ohnePreis;
        summe.fehler += bilanz.fehler;
        summe.abgelehnt ??= bilanz.abgelehnt;
      }
      if (summe.faellig)
        console.log(
          `[number-month] faellig=${String(summe.faellig)} gebucht=${String(summe.gebucht)} ` +
            `ohne_preis=${String(summe.ohnePreis)} fehler=${String(summe.fehler)}`,
        );
      return summe;
    } catch (fehler) {
      console.error("[number-month] Buchung fehlgeschlagen:", Reflect.get(Object(fehler), "message"));
      return { faellig: 0, gebucht: 0, ohnePreis: 0, fehler: 0 };
    }
  }

  async function settleDueNumberMonthMeters({ tenantId = null }: { tenantId?: string | null } = {}) {
    const { gebucht, abgelehnt } = await bucheFaelligeMonate(tenantId);
    if (abgelehnt) throw abgelehnt.reason;
    return { gebucht };
  }

  return { queueProvisioning, settleDueNumberMonthMeters };
}

type Wiederaufnahme = Ergebnis<
  | { reason: "redrive"; numberId: string; jobId: string; job: Bereitstellung }
  | { reason?: undefined; number: Nummer }
>;

type Triggerergebnis = Ergebnis<{ reason: string; numberId: string; jobId?: string }>;

export interface AusloeserNummernkauf {
  ensureTenant: (tenantId: string) => Promise<unknown>;
  legeNummerAn: (eingabe: { tenantId: string; number: Nummer; hoechstens: number; plattformHoechstens: number }) => Promise<{ ok: boolean } | null>;
  entferneNummer: (eingabe: { tenantId: string; numberId: string }) => Promise<unknown>;
}

export interface Ausloeser {
  triggerTenantProvisioning: (tenantId: string) => Promise<Triggerergebnis>;
}

export interface AusloeserDeps extends Vergabe {
  store: VergabeSpeicher & { stammdatenSchreiben?: (tenantId: string, schluessel: readonly string[]) => void };
  config: {
    provisioning: {
      maxNumbers: number;
      maxNumbersPerTenant: number;
      provisioningEnabled: boolean;
      provisioningRedriveMaxAgeMs: number;
    };
  };
  bereiche: { nummernkauf: AusloeserNummernkauf };
  resolveProvisionRetry: (
    zustand: Zustand,
    eingabe: { tenantId: string; maxNumbers: number; maxNumbersPerTenant: number },
  ) => Wiederaufnahme;
  audit: (aktion: string, kennung: string | null, detail: string) => unknown;
  redriveProvisioningJobs: (jobs: Bereitstellung[]) => void;
  runProvisioningDrainExclusive: () => Promise<unknown>;
}

export function makeProvisioningAusloeser({
  store,
  config,
  bereiche,
  resolveProvisionRetry,
  audit,
  queueProvisioning,
  settleDueNumberMonthMeters,
  redriveProvisioningJobs,
  runProvisioningDrainExclusive,
}: AusloeserDeps): Ausloeser {
  async function nummerUnterSperre(zustand: Zustand, ergebnis: Wiederaufnahme, tenantId: string): Promise<Ergebnis<never> | null> {
    if (!ergebnis.ok || ergebnis.wert.reason === PROVISION_REASON.REDRIVE) return null;
    const { number } = ergebnis.wert;
    const stelle = zustand.numbers.indexOf(number);
    zustand.numbers.splice(stelle, 1);
    const ausDatenbank = () => bereiche.nummernkauf.entferneNummer({ tenantId, numberId: number.id });
    let gebucht;
    try {
      gebucht = await bereiche.nummernkauf.legeNummerAn({
        tenantId,
        number,
        hoechstens: Math.min(1, config.provisioning.maxNumbersPerTenant),
        plattformHoechstens: config.provisioning.maxNumbers,
      });
    } catch (fehler) {
      await ausDatenbank().catch(() => undefined);
      throw fehler;
    }
    if (gebucht && !gebucht.ok) {
      await ausDatenbank();
      return ablehnung(PROVISION_REASON.ALREADY_PROVISIONED);
    }
    zustand.numbers.splice(stelle, 0, number);
    return null;
  }

  async function triggerTenantProvisioning(tenantId: string): Promise<Triggerergebnis> {
    await bereiche.nummernkauf.ensureTenant(tenantId);
    await settleDueNumberMonthMeters({ tenantId }).catch((fehler: unknown) => {
      console.error("[number-month]", Reflect.get(Object(fehler), "message"));
    });
    const numberResult = await store
      .withStoreLock(async () => {
        const zustand = store.load();
        const retry = resolveProvisionRetry(zustand, {
          tenantId,
          maxNumbers: config.provisioning.maxNumbers,
          maxNumbersPerTenant: config.provisioning.maxNumbersPerTenant,
        });
        const abgelehnt = await nummerUnterSperre(zustand, retry, tenantId);
        if (abgelehnt) return abgelehnt;
        const grund = retry.ok ? undefined : retry.fehler;
        if (shouldPersistProvisionResult({ ok: retry.ok, reason: grund })) {
          store.save();
          store.stammdatenSchreiben?.(tenantId, SKIP_VERMERK_SCHLUESSEL);
        }
        return retry;
      })
      .catch((fehler: unknown) => {
        console.error(
          "[webhook-provision] Persistenz fehlgeschlagen:",
          Reflect.get(Object(fehler), "message"),
        );
        return ablehnung(PROVISION_REASON.PERSIST_ERROR);
      });
    if (!numberResult.ok) {
      if (numberResult.fehler !== PROVISION_REASON.ALREADY_PROVISIONED)
        audit("webhook_provision_skipped", null, `tenant=${tenantId} grund=${numberResult.fehler}`);
      return ablehnung(numberResult.fehler);
    }
    const vergabe = numberResult.wert;
    const numberId = vergabe.reason === PROVISION_REASON.REDRIVE ? vergabe.numberId : vergabe.number.id;
    if (!config.provisioning.provisioningEnabled) return ok({ reason: PROVISION_REASON.DRY_RUN, numberId });
    if (vergabe.reason === PROVISION_REASON.REDRIVE) {
      redriveProvisioningJobs([vergabe.job]);
      return ok({ reason: PROVISION_REASON.REDRIVE, numberId, jobId: vergabe.jobId });
    }
    const jobRes = await queueProvisioning(numberId, tenantId);
    if (!jobRes.ok) return ablehnung(PROVISION_REASON.PERSIST_ERROR);
    runProvisioningDrainExclusive().catch((fehler: unknown) => {
      console.error("[provision-drain]", Reflect.get(Object(fehler), "message"));
    });
    return ok({ reason: PROVISION_REASON.QUEUED, numberId, jobId: jobRes.wert.jobId });
  }

  return { triggerTenantProvisioning };
}
