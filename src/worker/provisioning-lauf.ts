import { makeSingleFlight } from "../single-flight.ts";
import type { handleProvisionJob as HandleProvisionJob } from "./provisioning.ts";
import { NUMBER_STATUS, PROVISIONING_JOB_STATUS } from "../begriffe/nummern.ts";
import { PROVIDER, PROVISION_NUMBER_JOB } from "../begriffe/nummern-vergabe.ts";
import { searchParamsForCountry, holdAmountForCountry } from "../telephony/provisioning-geo.ts";
import { elevenlabsNummern } from "../elevenlabs/nummern-port.ts";
import { ANRUFSTART_JOB } from "../begriffe/anrufe.ts";
import type { Nummer, Zustand } from "./provisioning-abgleich.ts";
import { loescheTakt, type stelleTakt } from "../utils/zeitquelle.ts";

const ABGESCHALTET_MELDUNG = "Warteschlange gestoppt - Auftrag wird zurueckgestellt";
const TAKT_INTERVALL_MS = 30_000;
const ANRUFSTART_TAKT_MS = 2000;

type Taktgeber = ReturnType<typeof stelleTakt>;

type JobDeps = Parameters<typeof HandleProvisionJob> extends [unknown, unknown, infer Deps] ? Deps : never;
interface JobErgebnis {
  skipped?: boolean;
  status?: string | null;
  number?: Nummer;
}
type NummernPort = ReturnType<typeof elevenlabsNummern>;
type SipRegistrar = ReturnType<NummernPort["sipRegistrarWennAktiv"]>;
type TrunkSchreiber = ReturnType<NummernPort["inboundTrunkSchreiberWennErlaubt"]>;

interface LaufDeps {
  provisioner: JobDeps["provisioner"];
  billing?: JobDeps["billing"];
  sipRegistrar?: SipRegistrar;
  inboundTrunkSchreiber?: TrunkSchreiber;
  sichern?: (tenantId: string) => Promise<unknown>;
}
type JobOptionen = ReturnType<typeof jobOptionsFor>;

type ElevenlabsKonfig = Parameters<ReturnType<typeof elevenlabsNummern>["sipRegistrarWennAktiv"]>[0] &
  Parameters<ReturnType<typeof elevenlabsNummern>["inboundTrunkSchreiberWennErlaubt"]>[0];

interface BillingKonfig {
  paymentEnabled: boolean;
  numberSetupFeeCents: number;
  paymentCurrency: string | undefined;
}

export interface WarteschlangenJob {
  idempotencyKey: string;
  payload: { numberId: string };
}

export interface LaufAbhaengigkeiten {
  store: { load: () => Zustand; save: () => void; nummernSichern?: (tenantId: string) => Promise<unknown> };
  config: ElevenlabsKonfig & { billing: BillingKonfig };
  queue: { drain: (handler: ((job: WarteschlangenJob) => unknown) | null, art?: string) => Promise<unknown> };
  billing: NonNullable<JobDeps["billing"]>;
  metering: { recordNumberMonthMeter: (nummer: Nummer | undefined, jetztIso: string, bestaetigungen: Promise<void>[]) => unknown };
  numberProvisioning: (anbieter: string) => JobDeps["provisioner"];
  handleProvisionJob: (zustand: Zustand, job: WarteschlangenJob, deps: LaufDeps & { opts: JobOptionen }) => Promise<JobErgebnis>;
  markProvisioningJob: (zustand: Zustand, jobId: string, ...ergebnis: [status: string, lastError?: unknown]) => unknown;
  findNumber: (zustand: Zustand, numberId: string) => Nummer | null;
  istGestoppt: () => boolean;
  jetzt: () => number;
}

function jobOptionsFor(number: Nummer | null, billingConfig: BillingKonfig) {
  const country = number?.country;
  const geo = searchParamsForCountry(country);
  if (!billingConfig.paymentEnabled) return geo;
  return {
    ...geo,
    holdAmountCents: holdAmountForCountry(country, billingConfig.numberSetupFeeCents),
    currency: billingConfig.paymentCurrency,
  };
}

function skippedOverFailedNumber(result: JobErgebnis) {
  return Boolean(result.skipped && result.status === NUMBER_STATUS.FAILED);
}

function isNewPaidNumber(result: JobErgebnis, billingConfig: BillingKonfig) {
  return Boolean(billingConfig.paymentEnabled && result.number);
}

export function makeProvisioningLauf({
  store,
  config,
  queue,
  billing,
  metering,
  numberProvisioning,
  handleProvisionJob,
  markProvisioningJob,
  findNumber,
  istGestoppt,
  jetzt,
}: LaufAbhaengigkeiten): () => Promise<void> {
  async function runQueuedJob(state: Zustand, queuedJob: WarteschlangenJob, deps: LaufDeps) {
    if (istGestoppt()) throw new Error(ABGESCHALTET_MELDUNG);
    const record = state.provisioningJobs.find(
      (eintrag) => eintrag.idempotencyKey === queuedJob.idempotencyKey,
    );
    const opts = jobOptionsFor(findNumber(state, queuedJob.payload.numberId), config.billing);
    let result;
    try {
      result = await handleProvisionJob(state, queuedJob, { ...deps, opts });
      if (skippedOverFailedNumber(result)) return;
      if (record) markProvisioningJob(state, record.id, PROVISIONING_JOB_STATUS.DONE);
      store.save();
    } catch (fehler) {
      if (record)
        markProvisioningJob(
          state,
          record.id,
          PROVISIONING_JOB_STATUS.FAILED,
          Reflect.get(Object(fehler), "message"),
        );
      store.save();
      console.error("[provision-worker]", Reflect.get(Object(fehler), "message"));
      await sichereMandantFailSoft(state, queuedJob, record);
      throw fehler;
    }
    const monatsbeleg = meterNewNumber(result);
    await sichereMandant(state, queuedJob, record);
    await monatsbeleg;
  }

  async function sichereMandant(state: Zustand, queuedJob: WarteschlangenJob, record: { tenantId: string } | undefined) {
    const mandant = record?.tenantId ?? findNumber(state, queuedJob.payload.numberId)?.tenantId;
    if (mandant) await store.nummernSichern?.(mandant);
  }

  async function sichereMandantFailSoft(state: Zustand, queuedJob: WarteschlangenJob, record: { tenantId: string } | undefined) {
    try {
      await sichereMandant(state, queuedJob, record);
    } catch (fehler) {
      console.error("[provision-worker] Sichern FEHLGESCHLAGEN:", Reflect.get(Object(fehler), "message"));
    }
  }

  function meldeMonatsbeleg(fehler: unknown) {
    console.error("[provision-worker] Monatsbeleg fehlgeschlagen:", Reflect.get(Object(fehler), "message"));
  }

  function meterNewNumber(result: JobErgebnis): Promise<unknown> | undefined {
    if (!isNewPaidNumber(result, config.billing)) return;
    const bestaetigungen: Promise<void>[] = [];
    try {
      metering.recordNumberMonthMeter(result.number, new Date(jetzt()).toISOString(), bestaetigungen);
    } catch (fehler) {
      meldeMonatsbeleg(fehler);
    }
    const gespeichert = Promise.all(bestaetigungen);
    gespeichert.catch(meldeMonatsbeleg);
    return gespeichert;
  }

  async function runProvisioningDrain() {
    if (istGestoppt()) return;
    const state = store.load();
    const deps: LaufDeps = {
      provisioner: numberProvisioning(PROVIDER.TELNYX),
      sichern: (tenantId) => store.nummernSichern?.(tenantId) ?? Promise.resolve(),
    };
    deps.sipRegistrar = elevenlabsNummern().sipRegistrarWennAktiv(config);
    deps.inboundTrunkSchreiber = elevenlabsNummern().inboundTrunkSchreiberWennErlaubt(config);
    if (config.billing.paymentEnabled) deps.billing = billing;
    await queue.drain((queuedJob) => runQueuedJob(state, queuedJob, deps), PROVISION_NUMBER_JOB);
  }

  return runProvisioningDrain;
}

export type TaktWarteschlange = LaufAbhaengigkeiten["queue"] & {
  start?: () => Promise<unknown>;
  stop?: () => Promise<unknown>;
};

interface TaktAbhaengigkeiten {
  config: { provisioning: { provisioningEnabled: boolean } };
  queue: TaktWarteschlange;
  anrufstartHandler: ((job: WarteschlangenJob) => unknown) | null;
  runProvisioningDrainExclusive: () => Promise<void>;
  starteTakt: typeof stelleTakt;
  merkeStopp: () => void;
}

export function makeProvisioningTakt({
  config,
  queue,
  anrufstartHandler,
  runProvisioningDrainExclusive,
  starteTakt,
  merkeStopp,
}: TaktAbhaengigkeiten): { startQueue: () => Promise<void>; stopQueue: () => Promise<boolean> } {
  let anrufstartGestoppt = false;

  async function runAnrufstartDrain() {
    if (anrufstartGestoppt) return;
    await queue.drain(anrufstartHandler, ANRUFSTART_JOB);
  }

  const runAnrufstartDrainExclusive = makeSingleFlight(runAnrufstartDrain);

  function macheTakt(abruf: () => Promise<void>, praefix: string) {
    let laeuft = false;
    return function beginneTaktAbruf() {
      if (laeuft) return;
      laeuft = true;
      abruf()
        .catch((fehler: unknown) => {
          console.error(praefix, Reflect.get(Object(fehler), "message"));
        })
        .finally(() => {
          laeuft = false;
        });
    };
  }

  let takt: Taktgeber | undefined;
  let anrufstartTakt: Taktgeber | undefined;

  async function startQueue() {
    if (anrufstartHandler)
      anrufstartTakt = starteTakt(
        macheTakt(runAnrufstartDrainExclusive, "[anrufstart-takt]"),
        ANRUFSTART_TAKT_MS,
      ).unref();
    if (typeof queue.start !== "function") return;
    await queue.start();
    if (config.provisioning.provisioningEnabled)
      takt = starteTakt(
        macheTakt(runProvisioningDrainExclusive, "[provision-takt]"),
        TAKT_INTERVALL_MS,
      ).unref();
  }

  async function stopQueue() {
    loescheTakt(anrufstartTakt);
    anrufstartGestoppt = true;
    await runAnrufstartDrainExclusive();
    if (typeof queue.stop !== "function") return false;
    loescheTakt(takt);
    merkeStopp();
    await runProvisioningDrainExclusive();
    await queue.stop();
    return true;
  }

  return { startQueue, stopQueue };
}
