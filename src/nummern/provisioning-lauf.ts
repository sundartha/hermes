import type { handleProvisionJob as HandleProvisionJob } from "./provisioning.ts";
import { NUMBER_STATUS, PROVISIONING_JOB_STATUS } from "../begriffe/nummern.ts";
import { PROVIDER, PROVISION_NUMBER_JOB } from "../begriffe/nummern-vergabe.ts";
import { searchParamsForCountry } from "./provisioning-geo.ts";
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
  sipRegistrar?: SipRegistrar;
  inboundTrunkSchreiber?: TrunkSchreiber;
  sichern?: (tenantId: string) => Promise<unknown>;
}
type JobOptionen = ReturnType<typeof jobOptionsFor>;

type ElevenlabsKonfig = Parameters<ReturnType<typeof elevenlabsNummern>["sipRegistrarWennAktiv"]>[0] &
  Parameters<ReturnType<typeof elevenlabsNummern>["inboundTrunkSchreiberWennErlaubt"]>[0];

export interface WarteschlangenJob {
  idempotencyKey: string;
  payload: { numberId: string; tenantId?: string };
}

export interface Kaufstand {
  number: Nummer | null;
  job: { id: string; tenantId: string } | null;
}

export interface LaufNummernkauf {
  kaufstand: (eingabe: { numberId: string; tenantId?: string | undefined; idempotencyKey: string }) => Promise<Kaufstand>;
  auftragMarkieren: (eingabe: { tenantId: string; jobId: string; status: string; lastError?: unknown }) => Promise<void>;
}

export interface LaufAbhaengigkeiten {
  store: { load: () => Zustand; save: () => void; nummernSichern?: (tenantId: string) => Promise<unknown> };
  bereiche: { nummernkauf: LaufNummernkauf };
  config: ElevenlabsKonfig;
  queue: { drain: (handler: ((job: WarteschlangenJob) => unknown) | null, art?: string, optionen?: { gleichzeitig?: boolean }) => Promise<unknown> };
  metering: { recordNumberMonthMeter: (nummer: Nummer | undefined, jetztIso: string, bestaetigungen: Promise<void>[]) => unknown };
  numberProvisioning: (anbieter: string) => JobDeps["provisioner"];
  handleProvisionJob: (zustand: Zustand, job: WarteschlangenJob, deps: LaufDeps & { opts: JobOptionen }) => Promise<JobErgebnis>;
  istGestoppt: () => boolean;
  jetzt: () => number;
}

function jobOptionsFor(number: Nummer | null) {
  return searchParamsForCountry(number?.country);
}

function isNewPaidNumber(result: JobErgebnis) {
  return Boolean(result.number);
}

function istErledigt(result: JobErgebnis) {
  const status = result.status ?? null;
  return isNewPaidNumber(result) || status === null || status === NUMBER_STATUS.ACTIVE || status === NUMBER_STATUS.RELEASED;
}

export function makeProvisioningLauf({
  store,
  bereiche,
  config,
  queue,
  metering,
  numberProvisioning,
  handleProvisionJob,
  istGestoppt,
  jetzt,
}: LaufAbhaengigkeiten): () => Promise<void> {
  async function leseKaufstand({ payload, idempotencyKey }: WarteschlangenJob): Promise<Kaufstand> {
    try {
      return await bereiche.nummernkauf.kaufstand({ numberId: payload.numberId, tenantId: payload.tenantId, idempotencyKey });
    } catch (fehler) {
      console.error("[provision-worker]", Reflect.get(Object(fehler), "message"));
      throw fehler;
    }
  }

  async function runQueuedJob(state: Zustand, queuedJob: WarteschlangenJob, deps: LaufDeps) {
    if (istGestoppt()) throw new Error(ABGESCHALTET_MELDUNG);
    const stand = await leseKaufstand(queuedJob);
    const result = stand.number ? await kaufe(state, queuedJob, { deps, stand }) : { skipped: true, status: null };
    const monatsbeleg = meterNewNumber(result);
    await sichereMandant(stand);
    if (istErledigt(result)) await markiere(stand, PROVISIONING_JOB_STATUS.DONE);
    await monatsbeleg;
  }

  async function kaufe(state: Zustand, queuedJob: WarteschlangenJob, { deps, stand }: { deps: LaufDeps; stand: Kaufstand }) {
    try {
      return await handleProvisionJob(state, queuedJob, { ...deps, opts: jobOptionsFor(stand.number) });
    } catch (fehler) {
      const meldung: unknown = Reflect.get(Object(fehler), "message");
      console.error("[provision-worker]", meldung);
      await failSoft("Sichern", () => sichereMandant(stand));
      await failSoft("Vermerk failed", () => markiere(stand, PROVISIONING_JOB_STATUS.FAILED, meldung));
      throw fehler;
    }
  }

  async function markiere({ job }: Kaufstand, status: string, lastError?: unknown) {
    if (job) await bereiche.nummernkauf.auftragMarkieren({ tenantId: job.tenantId, jobId: job.id, status, lastError });
  }

  async function sichereMandant({ number, job }: Kaufstand) {
    const mandant = job?.tenantId ?? number?.tenantId;
    if (mandant) await store.nummernSichern?.(mandant);
  }

  async function failSoft(was: string, schreiben: () => Promise<unknown>) {
    try {
      await schreiben();
    } catch (fehler) {
      console.error(`[provision-worker] ${was} FEHLGESCHLAGEN:`, Reflect.get(Object(fehler), "message"));
    }
  }

  function meldeMonatsbeleg(fehler: unknown) {
    console.error("[provision-worker] Monatsbeleg fehlgeschlagen:", Reflect.get(Object(fehler), "message"));
  }

  function meterNewNumber(result: JobErgebnis): Promise<unknown> | undefined {
    if (!isNewPaidNumber(result)) return;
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

  let offeneAnrufstarts: Promise<void> = Promise.resolve();

  function meldeAnrufstartFehler(fehler: unknown) {
    console.error("[anrufstart-takt]", Reflect.get(Object(fehler), "message"));
  }

  function beginneAnrufstartTakt() {
    if (anrufstartGestoppt) return;
    const drain = Promise.resolve().then(() => queue.drain(anrufstartHandler, ANRUFSTART_JOB, { gleichzeitig: true }));
    const abruf = drain.then(() => undefined, meldeAnrufstartFehler);
    offeneAnrufstarts = Promise.all([offeneAnrufstarts, abruf]).then(() => undefined);
  }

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
      anrufstartTakt = starteTakt(beginneAnrufstartTakt, ANRUFSTART_TAKT_MS).unref();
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
    await offeneAnrufstarts;
    if (typeof queue.stop !== "function") return false;
    loescheTakt(takt);
    merkeStopp();
    await runProvisioningDrainExclusive();
    await queue.stop();
    return true;
  }

  return { startQueue, stopQueue };
}
