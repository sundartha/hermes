import type { handleProvisionJob as HandleProvisionJob } from "./provisioning.ts";
import { NUMBER_STATUS, PROVISIONING_JOB_STATUS } from "../begriffe/nummern.ts";
import { PROVIDER, PROVISION_NUMBER_JOB } from "../begriffe/nummern-vergabe.ts";
import { searchParamsForCountry, holdAmountForCountry } from "../telephony/provisioning-geo.ts";
import { elevenlabsNummern } from "../elevenlabs/nummern-port.ts";
import type { Nummer, Zustand } from "./provisioning-abgleich.ts";

const ABGESCHALTET_MELDUNG = "Warteschlange gestoppt - Auftrag wird zurueckgestellt";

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
  store: { load: () => Zustand; save: () => void };
  config: ElevenlabsKonfig & { billing: BillingKonfig };
  queue: { drain: (handler: ((job: WarteschlangenJob) => unknown) | null, art?: string) => Promise<unknown> };
  billing: NonNullable<JobDeps["billing"]>;
  metering: { recordNumberMonthMeter: (nummer: Nummer | undefined, jetztIso: string) => unknown };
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
      throw fehler;
    }
    meterNewNumber(result);
  }

  function meterNewNumber(result: JobErgebnis) {
    if (!isNewPaidNumber(result, config.billing)) return;
    try {
      metering.recordNumberMonthMeter(result.number, new Date(jetzt()).toISOString());
    } catch (fehler) {
      console.error(
        "[provision-worker] Monatsbeleg fehlgeschlagen:",
        Reflect.get(Object(fehler), "message"),
      );
    }
  }

  async function runProvisioningDrain() {
    if (istGestoppt()) return;
    const state = store.load();
    const deps: LaufDeps = { provisioner: numberProvisioning(PROVIDER.TELNYX) };
    deps.sipRegistrar = elevenlabsNummern().sipRegistrarWennAktiv(config);
    deps.inboundTrunkSchreiber = elevenlabsNummern().inboundTrunkSchreiberWennErlaubt(config);
    if (config.billing.paymentEnabled) deps.billing = billing;
    await queue.drain((queuedJob) => runQueuedJob(state, queuedJob, deps), PROVISION_NUMBER_JOB);
  }

  return runProvisioningDrain;
}
