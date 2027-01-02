import { z } from "zod";
import type { handleProvisionJob as HandleProvisionJob, Nummernkauf } from "./provisioning.ts";
import {
  NUMBER_STATUS,
  PROVISIONING_JOB_STATUS,
  PROVIDER,
  PROVISION_NUMBER_JOB,
  ANRUFSTART_JOB,
  STRIPE_KUNDE_JOB,
  type GespeicherteNummer,
} from "../begriffe/eingang.ts";
import { searchParamsForCountry } from "./provisioning-geo.ts";
import { elevenlabsNummern } from "./nummern-port.ts";
import type { Kaufstand, NummernkaufAblage } from "./nummernkauf-ablage.ts";
import { loescheTakt, type stelleTakt } from "../utils/eingang.ts";

const ABGESCHALTET_MELDUNG = "Warteschlange gestoppt - Auftrag wird zurueckgestellt";
const TAKT_INTERVALL_MS = 30_000;
const SCHNELLER_TAKT_MS = 2000;
const STRIPE_KUNDEN_GLEICHZEITIG = 5;
const STRIPE_KUNDE = z.object({ kunde: z.string().min(1) });
const KAUFAUFTRAG = z.object({ numberId: z.string().min(1), tenantId: z.string().min(1) });

type Taktgeber = ReturnType<typeof stelleTakt>;

type JobDeps = Parameters<typeof HandleProvisionJob> extends [unknown, unknown, infer Deps] ? Deps : never;
interface JobErgebnis {
  skipped?: boolean;
  status?: string | null;
  number?: GespeicherteNummer;
  registrierungOffen?: boolean;
}
type NummernPort = ReturnType<typeof elevenlabsNummern>;
type SipRegistrar = ReturnType<NummernPort["sipRegistrarWennAktiv"]>;
type TrunkSchreiber = ReturnType<NummernPort["inboundTrunkSchreiberWennErlaubt"]>;

interface LaufDeps {
  provisioner: JobDeps["provisioner"];
  sipRegistrar?: SipRegistrar;
  inboundTrunkSchreiber?: TrunkSchreiber;
}
type JobOptionen = ReturnType<typeof jobOptionsFor>;

type ElevenlabsKonfig = Parameters<ReturnType<typeof elevenlabsNummern>["sipRegistrarWennAktiv"]>[0] &
  Parameters<ReturnType<typeof elevenlabsNummern>["inboundTrunkSchreiberWennErlaubt"]>[0];

export interface WarteschlangenJob {
  idempotencyKey: string;
  payload: unknown;
}

interface Kaufauftrag extends WarteschlangenJob {
  payload: z.infer<typeof KAUFAUFTRAG>;
}

export interface LaufAbhaengigkeiten {
  store: Nummernkauf & Pick<NummernkaufAblage, "kaufstand" | "auftragMarkieren">;
  config: ElevenlabsKonfig;
  queue: { drain: (handler: (job: WarteschlangenJob) => unknown, art?: string, optionen?: { gleichzeitig?: boolean | number; abbruch?: AbortSignal }) => Promise<unknown> };
  metering: { recordNumberMonthMeter: (nummer: GespeicherteNummer | undefined, jetztIso: string, bestaetigungen: Promise<void>[]) => unknown };
  numberProvisioning: (anbieter: string) => JobDeps["provisioner"];
  handleProvisionJob: (
    nummernkauf: Nummernkauf,
    job: Kaufauftrag,
    deps: LaufDeps & { opts: JobOptionen; number: GespeicherteNummer | null },
  ) => Promise<JobErgebnis>;
  istGestoppt: () => boolean;
  jetzt: () => number;
}

function jobOptionsFor(number: GespeicherteNummer | null) {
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
  config,
  queue,
  metering,
  numberProvisioning,
  handleProvisionJob,
  istGestoppt,
  jetzt,
}: LaufAbhaengigkeiten): () => Promise<void> {
  async function leseKaufstand(queuedJob: WarteschlangenJob): Promise<{ auftrag: Kaufauftrag; stand: Kaufstand }> {
    try {
      const auftrag = { ...queuedJob, payload: KAUFAUFTRAG.parse(queuedJob.payload) };
      const stand = await store.kaufstand({ ...auftrag.payload, idempotencyKey: auftrag.idempotencyKey });
      return { auftrag, stand };
    } catch (fehler) {
      console.error("[provision-worker]", Reflect.get(Object(fehler), "message"));
      throw fehler;
    }
  }

  async function runQueuedJob(queuedJob: WarteschlangenJob, deps: LaufDeps) {
    if (istGestoppt()) throw new Error(ABGESCHALTET_MELDUNG);
    const { auftrag, stand } = await leseKaufstand(queuedJob);
    const result = stand.number ? await kaufe(auftrag, { deps, stand }) : { skipped: true, status: null };
    const monatsbeleg = meterNewNumber(result);
    if (istErledigt(result)) await markiere(stand, PROVISIONING_JOB_STATUS.DONE);
    await monatsbeleg;
    if (result.registrierungOffen) throw new Error(`Registrierung nicht gespeichert, Auftrag wird wiederholt: number=${String(stand.number?.id)}`);
  }

  async function kaufe(auftrag: Kaufauftrag, { deps, stand }: { deps: LaufDeps; stand: Kaufstand }) {
    try {
      return await handleProvisionJob(store, auftrag, { ...deps, opts: jobOptionsFor(stand.number), number: stand.number });
    } catch (fehler) {
      const meldung: unknown = Reflect.get(Object(fehler), "message");
      console.error("[provision-worker]", meldung);
      await failSoft("Vermerk failed", () => markiere(stand, PROVISIONING_JOB_STATUS.FAILED, meldung));
      throw fehler;
    }
  }

  async function markiere({ job }: Kaufstand, status: string, lastError?: unknown) {
    if (job) await store.auftragMarkieren({ tenantId: job.tenantId, jobId: job.id, status, lastError });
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
    const deps: LaufDeps = {
      provisioner: numberProvisioning(PROVIDER.TELNYX),
    };
    deps.sipRegistrar = elevenlabsNummern().sipRegistrarWennAktiv(config);
    deps.inboundTrunkSchreiber = elevenlabsNummern().inboundTrunkSchreiberWennErlaubt(config);
    await queue.drain((queuedJob) => runQueuedJob(queuedJob, deps), PROVISION_NUMBER_JOB);
  }

  return runProvisioningDrain;
}

export type TaktWarteschlange = LaufAbhaengigkeiten["queue"] & {
  start?: (arten?: readonly string[]) => Promise<unknown>;
  stop?: () => Promise<unknown>;
};

interface TaktAbhaengigkeiten {
  config: { provisioning: { provisioningEnabled: boolean } };
  queue: TaktWarteschlange;
  anrufstartHandler: ((job: WarteschlangenJob) => unknown) | null;
  holeStripeKundeHandler: () => ((kunde: string) => unknown) | null;
  runProvisioningDrainExclusive: () => Promise<void>;
  starteTakt: typeof stelleTakt;
  merkeStopp: () => void;
}

export function makeProvisioningTakt({
  config,
  queue,
  anrufstartHandler,
  holeStripeKundeHandler,
  runProvisioningDrainExclusive,
  starteTakt,
  merkeStopp,
}: TaktAbhaengigkeiten): { startQueue: () => Promise<void>; stopQueue: () => Promise<boolean> } {
  const abschalten = new AbortController();
  const schnelleTakte: Taktgeber[] = [];
  let offeneAbrufe: Promise<void> = Promise.resolve();

  function starteSchnellenTakt(handler: (job: WarteschlangenJob) => unknown, art: string, gleichzeitig: true | number) {
    const beginneAbruf = () => {
      const drain = Promise.resolve().then(() => queue.drain(handler, art, { gleichzeitig, abbruch: abschalten.signal }));
      const abruf = drain.then(
        () => undefined,
        (fehler: unknown) => {
          console.error(`[${art}-takt]`, Reflect.get(Object(fehler), "message"));
        },
      );
      offeneAbrufe = Promise.all([offeneAbrufe, abruf]).then(() => undefined);
    };
    schnelleTakte.push(starteTakt(beginneAbruf, SCHNELLER_TAKT_MS).unref());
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

  async function startQueue() {
    if (anrufstartHandler) starteSchnellenTakt(anrufstartHandler, ANRUFSTART_JOB, true);
    const stripeKundeHandler = holeStripeKundeHandler();
    if (stripeKundeHandler)
      starteSchnellenTakt(({ payload }) => stripeKundeHandler(STRIPE_KUNDE.parse(payload).kunde), STRIPE_KUNDE_JOB, STRIPE_KUNDEN_GLEICHZEITIG);
    if (typeof queue.start !== "function") return;
    await queue.start([PROVISION_NUMBER_JOB]);
    if (config.provisioning.provisioningEnabled)
      takt = starteTakt(
        macheTakt(runProvisioningDrainExclusive, "[provision-takt]"),
        TAKT_INTERVALL_MS,
      ).unref();
  }

  async function stopQueue() {
    schnelleTakte.forEach(loescheTakt);
    loescheTakt(takt);
    abschalten.abort();
    await offeneAbrufe;
    if (typeof queue.stop !== "function") return false;
    merkeStopp();
    await runProvisioningDrainExclusive();
    await queue.stop();
    return true;
  }

  return { startQueue, stopQueue };
}
