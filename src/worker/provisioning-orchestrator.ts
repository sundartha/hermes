import { makeSingleFlight } from "../single-flight.ts";
import type { Lauf, LaufMitMeldung } from "../utils/zeitplan-im-prozess.ts";
import { PROVISION_NUMBER_JOB } from "../begriffe/nummern-vergabe.ts";
import { ANRUFSTART_JOB } from "../begriffe/anrufe.ts";
import { speicherBereiche } from "../store.js";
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
import { makeProvisioningLauf, type LaufAbhaengigkeiten, type WarteschlangenJob } from "./provisioning-lauf.ts";

const TAKT_INTERVALL_MS = 30_000;
const ANRUFSTART_TAKT_MS = 2000;

type Taktgeber = ReturnType<typeof setInterval>;

type Konfiguration = LaufAbhaengigkeiten["config"] & {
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
  billing: LaufAbhaengigkeiten["billing"];
  metering: VergabeMessung & LaufAbhaengigkeiten["metering"];
  numberProvisioning: LaufAbhaengigkeiten["numberProvisioning"];
  handleProvisionJob: LaufAbhaengigkeiten["handleProvisionJob"];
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

interface Warteschlange {
  enqueue: (auftrag: Auftrag) => unknown;
  drain: LaufAbhaengigkeiten["queue"]["drain"];
  start?: () => Promise<unknown>;
  stop?: () => Promise<unknown>;
  plane: (name: string, intervallMs: number, lauf: Lauf | LaufMitMeldung) => Promise<void>;
  ueberfaellige: () => Promise<string[]>;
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

  const runProvisioningDrain = makeProvisioningLauf({
    store,
    config,
    queue,
    billing,
    metering,
    numberProvisioning,
    handleProvisionJob,
    markProvisioningJob,
    findNumber,
    istGestoppt: () => gestoppt,
    jetzt: Date.now,
  });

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
