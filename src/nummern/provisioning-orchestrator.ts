import {
  makeSingleFlight,
  type Lauf,
  type LaufMitMeldung,
  jetztMs,
  stelleTakt,
} from "../utils/eingang.ts";
import { PROVISION_NUMBER_JOB, ANRUFSTART_JOB, STRIPE_KUNDE_JOB, type Nummernauftrag } from "../begriffe/eingang.ts";
import { speicherBereiche } from "../store/eingang.js";
import {
  makeProvisioningAbgleich,
  type Besitzlage,
  type Einteilbar,
} from "./provisioning-abgleich.ts";
import {
  makeProvisioningAusloeser,
  makeProvisioningVergabe,
  type Auftrag,
  type Ausloeser,
  type AusloeserDeps,
  type Vergabe,
  type VergabeDeps,
  type VergabeMessung,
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
    maxNumbersPerTenant: number;
    provisioningEnabled: boolean;
    provisioningRedriveMaxAgeMs: number;
  };
};

type Speicher = AusloeserDeps["store"] & VergabeDeps["store"] & { besitzLage?: () => Promise<Besitzlage> };

type StripeKundeHandler = (kunde: string) => unknown;

interface Orchestrator extends Vergabe, Ausloeser {
  startQueue: () => Promise<void>;
  stopQueue: () => Promise<boolean>;
  reiheAnrufstartEin: (callId: string) => unknown;
  reiheStripeKundeEin: (kunde: string) => unknown;
  setzeStripeKundeHandler: (handler: StripeKundeHandler) => void;
  plane: (name: string, intervallMs: number, lauf: Lauf | LaufMitMeldung) => Promise<void>;
  ueberfaelligeZeitplaene: () => Promise<string[]>;
  runProvisioningDrainExclusive: () => Promise<void>;
  reconcileOrphanedProvisioning: () => Promise<void>;
}

interface Abhaengigkeiten {
  store: Speicher;
  config: Konfiguration;
  queue: Warteschlange;
  metering: VergabeMessung & LaufAbhaengigkeiten["metering"];
  numberProvisioning: LaufAbhaengigkeiten["numberProvisioning"];
  handleProvisionJob: LaufAbhaengigkeiten["handleProvisionJob"];
  resolveProvisionRetry: AusloeserDeps["resolveProvisionRetry"];
  audit: AusloeserDeps["audit"];
  classifyQueuedProvisioningJobs: (
    zustand: Einteilbar,
    eingabe: { nowMs: number; maxAgeMs: number; kycMinLevel: string },
  ) => { close: Nummernauftrag[]; hold: { job: Nummernauftrag; reason: string }[]; redrive: Nummernauftrag[] };
  anrufstartHandler?: ((job: WarteschlangenJob) => unknown) | null;
  stripeKundeHandler?: StripeKundeHandler | null;
}

interface Warteschlange extends TaktWarteschlange {
  enqueue: (auftrag: Auftrag) => unknown;
  plane: (name: string, intervallMs: number, lauf: Lauf | LaufMitMeldung) => Promise<void>;
  ueberfaellige: () => Promise<string[]>;
}

function enqueueProvisioningJob(stelleEin: (auftrag: Auftrag) => unknown, job: Nummernauftrag) {
  return stelleEin({
    kind: PROVISION_NUMBER_JOB,
    payload: { numberId: job.numberId, tenantId: job.tenantId },
    idempotencyKey: job.idempotencyKey,
  });
}

export function makeProvisioningOrchestrator({
  store,
  config,
  queue,
  metering,
  numberProvisioning,
  handleProvisionJob,
  resolveProvisionRetry,
  audit,
  classifyQueuedProvisioningJobs,
  anrufstartHandler = null,
  stripeKundeHandler: anfangsHandler = null,
}: Abhaengigkeiten): Orchestrator {
  const bereiche = speicherBereiche(store);
  let gestoppt = false;
  let stripeKundeHandler = anfangsHandler;

  function stelleEin(auftrag: Auftrag) {
    if (gestoppt) return Promise.resolve(null);
    return queue.enqueue(auftrag);
  }

  const { queueProvisioning, settleDueNumberMonthMeters } = makeProvisioningVergabe({
    store,
    bereiche,
    metering,
    stelleEin,
    jetzt: jetztMs,
  });

  const runProvisioningDrain = makeProvisioningLauf({
    bereiche,
    config,
    queue,
    metering,
    numberProvisioning,
    handleProvisionJob,
    istGestoppt: () => gestoppt,
    jetzt: jetztMs,
  });

  const runProvisioningDrainExclusive = makeSingleFlight(runProvisioningDrain);

  function redriveProvisioningJobs(jobs: Nummernauftrag[]) {
    if (!jobs.length) return;
    Promise.all(jobs.map((job) => enqueueProvisioningJob(stelleEin, job)))
      .then(() => runProvisioningDrainExclusive())
      .catch((fehler: unknown) => {
        console.error("[provision-redrive]", Reflect.get(Object(fehler), "message"));
      });
  }

  const { triggerTenantProvisioning } = makeProvisioningAusloeser({
    config,
    store,
    bereiche,
    resolveProvisionRetry,
    audit,
    settleDueNumberMonthMeters,
    reiheKaufEin: (job) => enqueueProvisioningJob(stelleEin, job),
    redriveProvisioningJobs,
    runProvisioningDrainExclusive,
    jetzt: jetztMs,
  });

  const reconcileOrphanedProvisioning = makeProvisioningAbgleich({
    store,
    config,
    bereiche,
    classifyQueuedProvisioningJobs,
    redriveProvisioningJobs,
    jetzt: jetztMs,
  });

  const plane = (name: string, intervallMs: number, lauf: Lauf | LaufMitMeldung) => queue.plane(name, intervallMs, lauf);
  const ueberfaelligeZeitplaene = () => queue.ueberfaellige();

  const reiheAnrufstartEin = (callId: string) =>
    stelleEin({ kind: ANRUFSTART_JOB, payload: { callId }, idempotencyKey: `${ANRUFSTART_JOB}_${callId}` });

  const reiheStripeKundeEin = (kunde: string) =>
    stelleEin({ kind: STRIPE_KUNDE_JOB, payload: { kunde }, idempotencyKey: `${STRIPE_KUNDE_JOB}_${kunde}` });

  return {
    ...makeProvisioningTakt({
      config,
      queue,
      anrufstartHandler,
      holeStripeKundeHandler: () => stripeKundeHandler,
      runProvisioningDrainExclusive,
      starteTakt: stelleTakt,
      merkeStopp: () => {
        gestoppt = true;
      },
    }),
    reiheAnrufstartEin,
    reiheStripeKundeEin,
    setzeStripeKundeHandler: (handler) => {
      stripeKundeHandler = handler;
    },
    plane,
    ueberfaelligeZeitplaene,
    queueProvisioning,
    triggerTenantProvisioning,
    runProvisioningDrainExclusive,
    reconcileOrphanedProvisioning,
    settleDueNumberMonthMeters,
  };
}
