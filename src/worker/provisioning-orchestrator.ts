import { makeSingleFlight } from "../single-flight.ts";
import type { Lauf, LaufMitMeldung } from "../utils/zeitplan-im-prozess.ts";
import type { handleProvisionJob as HandleProvisionJob } from "./provisioning.ts";
import { NUMBER_STATUS, PROVISIONING_JOB_STATUS } from "../begriffe/nummern.ts";
import { PROVIDER, PROVISION_NUMBER_JOB } from "../begriffe/nummern-vergabe.ts";
import { ANRUFSTART_JOB } from "../begriffe/anrufe.ts";
import { searchParamsForCountry, holdAmountForCountry } from "../telephony/provisioning-geo.ts";
import { speicherBereiche } from "../store.js";
import { elevenlabsNummern } from "../elevenlabs/nummern-port.ts";
import {
  makeProvisioningAbgleich,
  type Bereitstellung,
  type Besitzlage,
  type FremderAuftrag,
  type Nummer,
  type Zustand,
} from "./provisioning-abgleich.ts";
import {
  makeProvisioningAusloeser,
  makeProvisioningVergabe,
  type Auftrag,
  type Ausloeser,
  type AusloeserDeps,
  type AusloeserNummernkauf,
  type JobEingabe,
  type Vergabe,
  type VergabeMessung,
  type VergabeNummernkauf,
} from "./provisioning-vergabe.ts";

const TAKT_INTERVALL_MS = 30_000;
const ANRUFSTART_TAKT_MS = 2000;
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
type Taktgeber = ReturnType<typeof setInterval>;

type ElevenlabsKonfig = Parameters<ReturnType<typeof elevenlabsNummern>["sipRegistrarWennAktiv"]>[0] &
  Parameters<ReturnType<typeof elevenlabsNummern>["inboundTrunkSchreiberWennErlaubt"]>[0];

interface BillingKonfig {
  paymentEnabled: boolean;
  numberSetupFeeCents: number;
  paymentCurrency: string | undefined;
}

type Konfiguration = ElevenlabsKonfig & {
  billing: BillingKonfig;
  provisioning: {
    maxNumbers: number;
    maxNumbersPerTenant: number;
    provisioningEnabled: boolean;
    provisioningRedriveMaxAgeMs: number;
  };
};

interface Speicher {
  withStoreLock: <T>(arbeit: () => Promise<T> | T) => Promise<T>;
  load: () => Zustand;
  save: () => void;
  stammdatenSchreiben?: (tenantId: string, schluessel: readonly string[]) => void;
  besitzLage?: () => Promise<Besitzlage>;
}

interface NummernkaufBereich extends VergabeNummernkauf, AusloeserNummernkauf {
  ladeFremdeOffeneAuftraege: (eigene: string | null) => Promise<FremderAuftrag[] | null>;
  uebernimmAuftrag: (eingabe: { tenantId: string; jobId: string; alt: string | null; neu: string | null }) => Promise<boolean>;
}

interface Orchestrator extends Vergabe, Ausloeser {
  startQueue: () => Promise<void>;
  stopQueue: () => Promise<boolean>;
  reiheAnrufstartEin: (callId: string) => unknown;
  plane: (name: string, intervallMs: number, lauf: Lauf | LaufMitMeldung) => Promise<void>;
  ueberfaelligeZeitplaene: () => Promise<string[]>;
  runProvisioningDrainExclusive: () => Promise<void>;
  reconcileOrphanedProvisioning: () => Promise<void>;
}

interface Abhaengigkeiten {
  store: Speicher;
  config: Konfiguration;
  queue: Warteschlange;
  billing: NonNullable<JobDeps["billing"]>;
  metering: VergabeMessung & {
    recordNumberMonthMeter: (nummer: Nummer | undefined, jetztIso: string) => unknown;
  };
  numberProvisioning: (anbieter: string) => JobDeps["provisioner"];
  handleProvisionJob: (zustand: Zustand, job: WarteschlangenJob, deps: LaufDeps & { opts: JobOptionen }) => Promise<JobErgebnis>;
  resolveProvisionRetry: AusloeserDeps["resolveProvisionRetry"];
  audit: AusloeserDeps["audit"];
  recordProvisioningJob: (zustand: Zustand, eingabe: JobEingabe) => Bereitstellung;
  markProvisioningJob: (zustand: Zustand, jobId: string, ...ergebnis: [status: string, lastError?: unknown]) => unknown;
  classifyQueuedProvisioningJobs: (
    zustand: Zustand,
    eingabe: { nowMs: number; maxAgeMs: number; kycMinLevel: string },
  ) => { close: Bereitstellung[]; hold: { job: Bereitstellung; reason: string }[]; redrive: Bereitstellung[] };
  findNumber: (zustand: Zustand, numberId: string) => Nummer | null;
  anrufstartHandler?: ((job: WarteschlangenJob) => unknown) | null;
}

interface WarteschlangenJob {
  idempotencyKey: string;
  payload: { numberId: string };
}

interface Warteschlange {
  enqueue: (auftrag: Auftrag) => unknown;
  drain: (handler: ((job: WarteschlangenJob) => unknown) | null, art?: string) => Promise<unknown>;
  start?: () => Promise<unknown>;
  stop?: () => Promise<unknown>;
  plane: (name: string, intervallMs: number, lauf: Lauf | LaufMitMeldung) => Promise<void>;
  ueberfaellige: () => Promise<string[]>;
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

function enqueueProvisioningJob(einreihen: (auftrag: Auftrag) => unknown, job: Bereitstellung) {
  return einreihen({
    kind: PROVISION_NUMBER_JOB,
    payload: { numberId: job.numberId },
    idempotencyKey: job.idempotencyKey,
  });
}

export function makeProvisioningOrchestrator({
  store,
  config,
  queue,
  billing,
  metering,
  numberProvisioning,
  handleProvisionJob,
  resolveProvisionRetry,
  audit,
  recordProvisioningJob,
  markProvisioningJob,
  classifyQueuedProvisioningJobs,
  findNumber,
  anrufstartHandler = null,
}: Abhaengigkeiten): Orchestrator {
  const bereiche: { nummernkauf: NummernkaufBereich } = speicherBereiche(store);
  let gestoppt = false;

  function einreihen(auftrag: Auftrag) {
    if (gestoppt) return Promise.resolve(null);
    return queue.enqueue(auftrag);
  }

  const { queueProvisioning, settleDueNumberMonthMeters } = makeProvisioningVergabe({
    store,
    config,
    bereiche,
    metering,
    findNumber,
    recordProvisioningJob,
    einreihen,
    jetzt: Date.now,
  });

  async function runQueuedJob(state: Zustand, queuedJob: WarteschlangenJob, deps: LaufDeps) {
    if (gestoppt) throw new Error(ABGESCHALTET_MELDUNG);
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
      metering.recordNumberMonthMeter(result.number, new Date().toISOString());
    } catch (fehler) {
      console.error(
        "[provision-worker] Monatsbeleg fehlgeschlagen:",
        Reflect.get(Object(fehler), "message"),
      );
    }
  }

  async function runProvisioningDrain() {
    if (gestoppt) return;
    const state = store.load();
    const deps: LaufDeps = { provisioner: numberProvisioning(PROVIDER.TELNYX) };
    deps.sipRegistrar = elevenlabsNummern().sipRegistrarWennAktiv(config);
    deps.inboundTrunkSchreiber = elevenlabsNummern().inboundTrunkSchreiberWennErlaubt(config);
    if (config.billing.paymentEnabled) deps.billing = billing;
    await queue.drain((queuedJob) => runQueuedJob(state, queuedJob, deps), PROVISION_NUMBER_JOB);
  }

  const runProvisioningDrainExclusive = makeSingleFlight(runProvisioningDrain);

  function redriveProvisioningJobs(jobs: Bereitstellung[]) {
    if (!jobs.length) return;
    Promise.all(jobs.map((job) => enqueueProvisioningJob(einreihen, job)))
      .then(() => runProvisioningDrainExclusive())
      .catch((fehler: unknown) => {
        console.error("[provision-redrive]", Reflect.get(Object(fehler), "message"));
      });
  }

  const { triggerTenantProvisioning } = makeProvisioningAusloeser({
    store,
    config,
    bereiche,
    resolveProvisionRetry,
    audit,
    queueProvisioning,
    settleDueNumberMonthMeters,
    redriveProvisioningJobs,
    runProvisioningDrainExclusive,
    jetzt: Date.now,
  });

  const reconcileOrphanedProvisioning = makeProvisioningAbgleich({
    store,
    config,
    bereiche,
    classifyQueuedProvisioningJobs,
    markProvisioningJob,
    redriveProvisioningJobs,
    jetzt: Date.now,
  });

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
      anrufstartTakt = setInterval(
        macheTakt(runAnrufstartDrainExclusive, "[anrufstart-takt]"),
        ANRUFSTART_TAKT_MS,
      ).unref();
    if (typeof queue.start !== "function") return;
    await queue.start();
    if (config.provisioning.provisioningEnabled)
      takt = setInterval(
        macheTakt(runProvisioningDrainExclusive, "[provision-takt]"),
        TAKT_INTERVALL_MS,
      ).unref();
  }

  async function stopQueue() {
    clearInterval(anrufstartTakt);
    anrufstartGestoppt = true;
    await runAnrufstartDrainExclusive();
    if (typeof queue.stop !== "function") return false;
    clearInterval(takt);
    gestoppt = true;
    await runProvisioningDrainExclusive();
    await queue.stop();
    return true;
  }

  const plane = (name: string, intervallMs: number, lauf: Lauf | LaufMitMeldung) => queue.plane(name, intervallMs, lauf);
  const ueberfaelligeZeitplaene = () => queue.ueberfaellige();

  const reiheAnrufstartEin = (callId: string) =>
    einreihen({ kind: ANRUFSTART_JOB, payload: { callId }, idempotencyKey: `${ANRUFSTART_JOB}_${callId}` });

  return {
    startQueue,
    stopQueue,
    reiheAnrufstartEin,
    plane,
    ueberfaelligeZeitplaene,
    queueProvisioning,
    triggerTenantProvisioning,
    runProvisioningDrainExclusive,
    reconcileOrphanedProvisioning,
    settleDueNumberMonthMeters,
  };
}
