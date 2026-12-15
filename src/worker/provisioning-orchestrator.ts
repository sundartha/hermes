import { makeSingleFlight } from "../single-flight.ts";
import type { Lauf, LaufMitMeldung } from "../utils/zeitplan-im-prozess.ts";
import { PROVISION_NUMBER_JOB } from "../begriffe/nummern-vergabe.ts";
import { ANRUFSTART_JOB } from "../begriffe/anrufe.ts";
import { speicherBereiche } from "../store.js";
import { jetztMs, stelleTakt } from "../utils/zeitquelle.ts";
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
import {
  makeProvisioningLauf,
  makeProvisioningTakt,
  type LaufAbhaengigkeiten,
  type TaktWarteschlange,
  type WarteschlangenJob,
} from "./provisioning-lauf.ts";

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

interface Warteschlange extends TaktWarteschlange {
  enqueue: (auftrag: Auftrag) => unknown;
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
    jetzt: jetztMs,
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
    jetzt: jetztMs,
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
    jetzt: jetztMs,
  });

  const reconcileOrphanedProvisioning = makeProvisioningAbgleich({
    store,
    config,
    bereiche,
    classifyQueuedProvisioningJobs,
    markProvisioningJob,
    redriveProvisioningJobs,
    jetzt: jetztMs,
  });

  const plane = (name: string, intervallMs: number, lauf: Lauf | LaufMitMeldung) => queue.plane(name, intervallMs, lauf);
  const ueberfaelligeZeitplaene = () => queue.ueberfaellige();

  const reiheAnrufstartEin = (callId: string) =>
    einreihen({ kind: ANRUFSTART_JOB, payload: { callId }, idempotencyKey: `${ANRUFSTART_JOB}_${callId}` });

  return {
    ...makeProvisioningTakt({
      config,
      queue,
      anrufstartHandler,
      runProvisioningDrainExclusive,
      starteTakt: stelleTakt,
      merkeStopp: () => {
        gestoppt = true;
      },
    }),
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
