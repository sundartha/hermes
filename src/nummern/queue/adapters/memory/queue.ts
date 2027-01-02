import { AUFTRAG_ZURUECK, PROVISIONING_JOB_STATUS } from "../../../../begriffe/eingang.ts";
import { requireIdempotencyKey } from "../../idempotency-key.ts";
import { herzschlagUeberfaellig } from "../../zeitplan-frist.ts";
import {
  normalisiereLauf,
  type Lauf,
  type LaufMitMeldung,
  imHintergrund,
  jetztMs,
  stelleLauftakt,
} from "../../../../utils/eingang.ts";

interface Job {
  id: string;
  kind: string;
  payload: unknown;
  idempotencyKey: string;
  status: (typeof PROVISIONING_JOB_STATUS)[keyof typeof PROVISIONING_JOB_STATUS];
}

interface Auftrag {
  kind: string;
  payload: unknown;
  idempotencyKey: string;
}

interface MemoryQueue {
  enqueue: (auftrag: Auftrag) => string;
  drain: (handler: (job: Job) => unknown, art?: string, optionen?: DrainOptionen) => Promise<number>;
  plane: (name: string, intervallMs: number, lauf: Lauf | LaufMitMeldung) => Promise<void>;
  ueberfaellige: () => Promise<string[]>;
  warteschlangeZustand?: undefined;
}

interface DrainOptionen {
  gleichzeitig?: boolean | number;
  abbruch?: AbortSignal;
}

interface Zeitplan {
  intervallMs: number;
  seitMs: number;
  zuletztMs: number | null;
}

const JOB_ID_RADIX = 36;
const JOB_ID_RANDOM_START = 2;
const JOB_ID_RANDOM_END = 6;

export function makeMemoryQueue(): MemoryQueue {
  const jobs: Job[] = [];
  const byKey = new Map<string, string>();

  function enqueue({ kind, payload, idempotencyKey }: Auftrag): string {
    requireIdempotencyKey(idempotencyKey);
    const existing = byKey.get(idempotencyKey);
    if (existing && jobs.find((j) => j.id === existing)?.status === PROVISIONING_JOB_STATUS.QUEUED) return existing;
    const random = Math.random().toString(JOB_ID_RADIX).slice(JOB_ID_RANDOM_START, JOB_ID_RANDOM_END);
    const id = "job_" + jetztMs().toString(JOB_ID_RADIX) + random;
    jobs.push({ id, kind, payload, idempotencyKey, status: PROVISIONING_JOB_STATUS.QUEUED });
    byKey.set(idempotencyKey, id);
    return id;
  }

  const laufend = new Set<string>();

  async function arbeite(job: Job, handler: (job: Job) => unknown): Promise<void> {
    laufend.add(job.id);
    const status = await Promise.resolve()
      .then(() => handler(job))
      .then(
        (ergebnis) => (ergebnis === AUFTRAG_ZURUECK ? PROVISIONING_JOB_STATUS.QUEUED : PROVISIONING_JOB_STATUS.DONE),
        () => PROVISIONING_JOB_STATUS.FAILED,
      );
    Object.assign(job, { status });
    laufend.delete(job.id);
  }

  async function fuellePlaetze(handler: (job: Job) => unknown, passt: (job: Job) => boolean, platz: { grenze: number; abbruch: AbortSignal | undefined }): Promise<number> {
    if (platz.abbruch?.aborted) return 0;
    const offen = jobs.filter((job) => job.status === PROVISIONING_JOB_STATUS.QUEUED && passt(job));
    const wartend = offen.filter((job) => !laufend.has(job.id));
    const gestartet = wartend.slice(0, Math.max(0, platz.grenze - (offen.length - wartend.length)));
    for (const job of gestartet) laufend.add(job.id);
    const weitere = await Promise.all(gestartet.map((job) => arbeite(job, handler).then(() => fuellePlaetze(handler, passt, platz))));
    return weitere.reduce((summe, anzahl) => summe + anzahl, gestartet.length);
  }

  async function drain(handler: (job: Job) => unknown, art?: string, optionen: DrainOptionen = {}): Promise<number> {
    const passt = (job: Job) => art === undefined || job.kind === art;
    const passend = (job: Job) => job.status === PROVISIONING_JOB_STATUS.QUEUED && passt(job);
    if (typeof optionen.gleichzeitig === "number") return fuellePlaetze(handler, passt, { grenze: optionen.gleichzeitig, abbruch: optionen.abbruch });
    if (optionen.gleichzeitig === true) {
      const gestartet = jobs.filter((job) => passend(job) && !laufend.has(job.id));
      for (const job of gestartet) laufend.add(job.id);
      await Promise.all(gestartet.map((job) => arbeite(job, handler)));
      return gestartet.length;
    }
    let processed = 0;
    for (const job of jobs) {
      if (!passend(job)) continue;
      await arbeite(job, handler);
      processed++;
    }
    return processed;
  }

  const geplant = new Map<string, Zeitplan>();

  function plane(name: string, intervallMs: number, laufOderMeldung: Lauf | LaufMitMeldung): Promise<void> {
    const { lauf, beiFehler } = normalisiereLauf(laufOderMeldung);
    const eintrag: Zeitplan = { intervallMs, seitMs: jetztMs(), zuletztMs: null };
    geplant.set(name, eintrag);
    const starte = () => {
      const begonnen = lauf();
      imHintergrund(async () => {
        await begonnen;
        eintrag.zuletztMs = jetztMs();
      }, beiFehler);
    };
    stelleLauftakt(name, starte, intervallMs).unref();
    return Promise.resolve();
  }

  function ueberfaellige(): Promise<string[]> {
    const jetzt = jetztMs();
    return Promise.resolve(
      [...geplant].filter(([, eintrag]) => herzschlagUeberfaellig({ ...eintrag, jetztMs: jetzt })).map(([name]) => name),
    );
  }

  return { enqueue, drain, plane, ueberfaellige };
}
