import type { Clock, ConstructorOptions, Job, PgBoss } from "pg-boss";
import { ANRUFSTART_JOB, AUFTRAG_ZURUECK, STRIPE_KUNDE_JOB } from "../../../../begriffe/eingang.ts";
import {
  MS_PER_HOUR,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  ZaehlenderClient,
  jetztMs,
  loescheWecker,
  stelleWecker,
  fuehreLaufAus,
  normalisiereLauf,
  type Lauf,
  type LaufMitMeldung,
} from "../../../../utils/eingang.ts";
import { requireIdempotencyKey } from "../../idempotency-key.ts";
import { herzschlagUeberfaellig } from "../../zeitplan-frist.ts";

interface JobDaten {
  payload: unknown;
  idempotencyKey: string;
}

interface Auftrag extends JobDaten {
  kind: string;
}

interface Logger {
  error: (...args: unknown[]) => unknown;
}

interface PgBossQueueOptionen {
  connectionString?: string | undefined;
  schema?: string;
  clock?: Clock | undefined;
  logger?: Logger;
  poolMax?: number;
  bossOptions?: ConstructorOptions;
}

type BossOptionen = Required<Pick<PgBossQueueOptionen, "schema" | "logger" | "poolMax" | "bossOptions">> &
  Pick<PgBossQueueOptionen, "connectionString" | "clock">;

interface QueuedJob extends Auftrag {
  id: string;
}

interface PgBossQueue {
  enqueue: (auftrag: Auftrag) => Promise<string | null>;
  drain: (handler: Handler, art?: string, optionen?: DrainOptionen) => Promise<number>;
  plane: (name: string, intervallMs: number, lauf: Lauf | LaufMitMeldung) => Promise<void>;
  ueberfaellige: () => Promise<string[]>;
  warteschlangeZustand: () => Promise<{ art: string; laenge: number; aeltesteSekunden: number }[]>;
  start: (arten?: readonly string[]) => Promise<PgBoss>;
  stop: () => Promise<void>;
}

type Handler = (job: QueuedJob) => unknown;

interface DrainOptionen {
  gleichzeitig?: boolean | number;
  abbruch?: AbortSignal;
}

const DEFAULT_SCHEMA = "pgboss";
const DEAD_LETTER_SUFFIX = "_totpost";
const POOL_MAX = 4;
const RETRY_LIMIT = 3;
const RETRY_LIMIT_JE_ART: Readonly<Record<string, number>> = Object.freeze({ [ANRUFSTART_JOB]: 0, [STRIPE_KUNDE_JOB]: 0 });
const RETRY_DELAY_SECONDS = 30;
const RETRY_DELAY_MAX_SECONDS = 600;
const EXPIRE_SECONDS = 300;
const RETENTION_SECONDS = 604800;
const DELETE_AFTER_SECONDS = 86400;
const ZEITPLAN_DELETE_AFTER_SECONDS = 172800;
const DEAD_LETTER_RETENTION_SECONDS = 2592000;
const FETCH_BATCH_SIZE = 5;
const STOP_TIMEOUT_MS = 20000;
const ZEITPLAN_ABFRAGE_FRIST_MS = 2000;
const ZEITPLAN_MERKDAUER_MS = MS_PER_MINUTE;
const ZAEHLENDE_VERBINDUNG = { Client: ZaehlenderClient };
const ID_SEPARATOR = "/";
const MS_JE_SEKUNDE = MS_PER_SECOND;
const MINUTEN_JE_STUNDE = 60;
const STUNDEN_JE_TAG = 24;
const ZEITPLAN_PRAEFIX = "zeitplan_";
const INTERNER_PRAEFIX = "__pgboss__";
const ZEITPLAN_ABRUF_SEKUNDEN = 30;
const ZEITPLAN_HERZSCHLAG_SEKUNDEN = 30;
const ZEITPLAN_FRIST_MAX_SEKUNDEN = STUNDEN_JE_TAG * MINUTEN_JE_STUNDE * MINUTEN_JE_STUNDE;

function publicId(kind: string, id: string): string {
  return `${kind}${ID_SEPARATOR}${id}`;
}

function toQueuedJob(job: Job<JobDaten>): QueuedJob {
  return {
    id: publicId(job.name, job.id),
    kind: job.name,
    payload: job.data.payload,
    idempotencyKey: job.data.idempotencyKey,
  };
}

async function createBoss({ connectionString, schema, poolMax, clock, logger, bossOptions }: BossOptionen): Promise<PgBoss> {
  const { PgBoss } = await import("pg-boss");
  const instance = new PgBoss({
    ...(connectionString === undefined ? {} : { connectionString }),
    schema,
    max: poolMax,
    ...ZAEHLENDE_VERBINDUNG,
    schedule: true,
    ...(clock ? { clock } : {}),
    ...bossOptions,
  });
  instance.on("error", (err) => logger.error("[queue] pg-boss:", err.message));
  await instance.start();
  return instance;
}

async function ensureQueue(instance: PgBoss, kind: string): Promise<void> {
  await instance.createQueue(kind + DEAD_LETTER_SUFFIX, {
    retentionSeconds: DEAD_LETTER_RETENTION_SECONDS,
    deleteAfterSeconds: DEAD_LETTER_RETENTION_SECONDS,
  });
  await instance.createQueue(kind, {
    policy: "exclusive",
    deadLetter: kind + DEAD_LETTER_SUFFIX,
    retryLimit: RETRY_LIMIT_JE_ART[kind] ?? RETRY_LIMIT,
    retryDelay: RETRY_DELAY_SECONDS,
    retryBackoff: true,
    retryDelayMax: RETRY_DELAY_MAX_SECONDS,
    expireInSeconds: EXPIRE_SECONDS,
    retentionSeconds: RETENTION_SECONDS,
    deleteAfterSeconds: DELETE_AFTER_SECONDS,
  });
}

async function workQueueNames(instance: PgBoss): Promise<string[]> {
  const queues = await instance.getQueues();
  return queues
    .map((queue) => queue.name)
    .filter(
      (name) =>
        !name.endsWith(DEAD_LETTER_SUFFIX) &&
        !name.startsWith(ZEITPLAN_PRAEFIX) &&
        !name.startsWith(INTERNER_PRAEFIX),
    );
}

function cronFuerTakt(intervallMs: number): string {
  const stunden = intervallMs / MS_PER_HOUR;
  if (Number.isInteger(stunden) && stunden > 0 && STUNDEN_JE_TAG % stunden === 0) return `0 */${String(stunden)} * * *`;
  const minuten = intervallMs / MS_PER_MINUTE;
  if (Number.isInteger(minuten) && minuten > 0 && MINUTEN_JE_STUNDE % minuten === 0) return `*/${String(minuten)} * * * *`;
  throw new Error(`Takt ${String(intervallMs)} ms lässt sich nicht als Zeitplan ausdrücken`);
}

async function ensureZeitplanQueue(instance: PgBoss, queueName: string): Promise<void> {
  const optionen = {
    retryLimit: 0,
    expireInSeconds: ZEITPLAN_FRIST_MAX_SEKUNDEN,
    heartbeatSeconds: ZEITPLAN_HERZSCHLAG_SEKUNDEN,
    retentionSeconds: RETENTION_SECONDS,
    deleteAfterSeconds: ZEITPLAN_DELETE_AFTER_SECONDS,
  };
  await instance.createQueue(queueName, { policy: "exclusive", ...optionen });
  await instance.updateQueue(queueName, optionen);
}

async function wartendeJeArt(instance: PgBoss, schema: string, kind: string): Promise<{ laenge: number; aeltesteMs: number | null }> {
  const { rows } = await instance
    .getDb()
    .executeSql(
      `SELECT count(*) AS laenge, (extract(epoch FROM min(created_on)) * ${String(MS_JE_SEKUNDE)})::float8 AS "aeltesteMs" FROM ${schema}.job WHERE name = $1 AND state < 'active'`,
      [kind],
    );
  const zeile: unknown = Object(rows[0]);
  const aeltesteMs: unknown = Reflect.get(Object(zeile), "aeltesteMs");
  return { laenge: Number(Reflect.get(Object(zeile), "laenge")), aeltesteMs: aeltesteMs === null ? null : Number(aeltesteMs) };
}

async function gibZurueck(instance: PgBoss, job: Job<JobDaten>): Promise<void> {
  await instance.cancel(job.name, job.id);
  await instance.resume(job.name, job.id);
}

async function settle(instance: PgBoss, job: Job<JobDaten>, handler: Handler): Promise<void> {
  let ergebnis: unknown;
  try {
    ergebnis = await handler(toQueuedJob(job));
    if (ergebnis !== AUFTRAG_ZURUECK) await instance.complete(job.name, job.id);
  } catch (err) {
    await instance.fail(job.name, job.id, { message: String(Reflect.get(Object(err), "message") ?? err) });
  }
  if (ergebnis === AUFTRAG_ZURUECK) await gibZurueck(instance, job);
}

async function holeUndStarte(
  instance: PgBoss,
  kind: string,
  { handler, gleichzeitig, laufend, abbruch }: { handler: Handler; gleichzeitig: boolean; laufend: Promise<void>[]; abbruch: AbortSignal | undefined },
): Promise<number> {
  let processed = 0;
  while (!abbruch?.aborted) {
    const jobs = await instance.fetch<JobDaten>(kind, { batchSize: FETCH_BATCH_SIZE });
    if (jobs.length === 0) return processed;
    for (const job of jobs) {
      const arbeit = settle(instance, job, handler);
      if (gleichzeitig) {
        arbeit.catch(() => undefined);
        laufend.push(arbeit);
      } else await arbeit;
    }
    processed += jobs.length;
  }
  return processed;
}

interface Plaetze {
  grenze: number;
  belegt: Map<string, number>;
  abbruch: AbortSignal | undefined;
}

async function holeFuerPlaetze(instance: PgBoss, kind: string, { grenze, belegt }: Plaetze): Promise<Job<JobDaten>[]> {
  const vorher = belegt.get(kind) ?? 0;
  const frei = grenze - vorher;
  if (frei <= 0) return [];
  belegt.set(kind, grenze);
  let geholt: Job<JobDaten>[] = [];
  try {
    geholt = await instance.fetch<JobDaten>(kind, { batchSize: frei });
    return geholt;
  } finally {
    belegt.set(kind, (belegt.get(kind) ?? 0) - frei + geholt.length);
  }
}

async function fuellePlaetze(instance: PgBoss, kind: string, { handler, plaetze }: { handler: Handler; plaetze: Plaetze }): Promise<number> {
  if (plaetze.abbruch?.aborted) return 0;
  const { belegt } = plaetze;
  const jobs = await holeFuerPlaetze(instance, kind, plaetze);
  const arbeiten = jobs.map((job) =>
    settle(instance, job, handler)
      .finally(() => belegt.set(kind, (belegt.get(kind) ?? 0) - 1))
      .then(() => fuellePlaetze(instance, kind, { handler, plaetze })),
  );
  await Promise.allSettled(arbeiten);
  const weitere = await Promise.all(arbeiten);
  return weitere.reduce((summe, anzahl) => summe + anzahl, jobs.length);
}

async function drainKind(
  instance: PgBoss,
  kind: string,
  { handler, belegt, gleichzeitig = false, abbruch }: DrainOptionen & { handler: Handler; belegt: Plaetze["belegt"] },
): Promise<number> {
  if (typeof gleichzeitig === "number") return fuellePlaetze(instance, kind, { handler, plaetze: { grenze: gleichzeitig, belegt, abbruch } });
  const laufend: Promise<void>[] = [];
  const abholen = holeUndStarte(instance, kind, { handler, gleichzeitig, laufend, abbruch });
  await Promise.allSettled([abholen]);
  await Promise.allSettled(laufend);
  await Promise.all(laufend);
  return abholen;
}

type GeplanteZeitplaene = Map<string, { intervallMs: number; seitMs: number }>;

interface ZeitplanAbfrage {
  schema: string;
  verbinde: () => Promise<PgBoss>;
  jetzt: () => number;
}

async function letzteErfolge(instance: PgBoss, schema: string, namen: string[]): Promise<Map<string, number>> {
  const { rows } = await instance.getDb().executeSql(
    `SELECT plan.name, (extract(epoch FROM erfolg.completed_on) * ${String(MS_JE_SEKUNDE)})::float8 AS "zuletztMs"
     FROM unnest($1::text[]) AS plan(name)
     CROSS JOIN LATERAL (
       SELECT completed_on FROM ${schema}.job
       WHERE job.name = plan.name AND state = 'completed' AND completed_on IS NOT NULL
       ORDER BY completed_on DESC LIMIT 1
     ) AS erfolg`,
    [namen.map((name) => ZEITPLAN_PRAEFIX + name)],
  );
  return new Map(
    rows.map((zeile: unknown) => [
      String(Reflect.get(Object(zeile), "name")).slice(ZEITPLAN_PRAEFIX.length),
      Number(Reflect.get(Object(zeile), "zuletztMs")),
    ]),
  );
}

async function pruefeZeitplaene(geplant: GeplanteZeitplaene, { schema, verbinde, jetzt }: ZeitplanAbfrage): Promise<string[]> {
  const erfolge = await letzteErfolge(await verbinde(), schema, [...geplant.keys()]);
  const nachAbfrageMs = jetzt();
  return [...geplant]
    .filter(([name, zeitplan]) => herzschlagUeberfaellig({ ...zeitplan, zuletztMs: erfolge.get(name) ?? null, jetztMs: nachAbfrageMs }))
    .map(([name]) => name);
}

async function mitAbfrageFrist<T>(abfrage: Promise<T>): Promise<T> {
  let frist: NodeJS.Timeout | undefined;
  const abgelaufen = new Promise<never>((_resolve, reject) => {
    frist = stelleWecker(() => {
      reject(new Error(`Zeitplan-Abfrage dauert länger als ${String(ZEITPLAN_ABFRAGE_FRIST_MS)} ms`));
    }, ZEITPLAN_ABFRAGE_FRIST_MS);
  });
  try {
    return await Promise.race([abfrage, abgelaufen]);
  } finally {
    loescheWecker(frist);
  }
}

function gemerktePruefung({ pruefe, jetzt }: { pruefe: () => Promise<string[]>; jetzt: () => number }): () => Promise<string[]> {
  let gemerkt: { beginnMs: number; ergebnis: Promise<string[]> } | null = null;
  return () => {
    const beginnMs = jetzt();
    if (gemerkt && beginnMs - gemerkt.beginnMs < ZEITPLAN_MERKDAUER_MS) return gemerkt.ergebnis;
    const eintrag = { beginnMs, ergebnis: pruefe() };
    gemerkt = eintrag;
    eintrag.ergebnis.catch(() => {
      if (gemerkt === eintrag) gemerkt = null;
    });
    return eintrag.ergebnis;
  };
}

function makeUeberfaellige(geplant: GeplanteZeitplaene, abfrage: ZeitplanAbfrage): () => Promise<string[]> {
  const pruefung = gemerktePruefung({ pruefe: () => mitAbfrageFrist(pruefeZeitplaene(geplant, abfrage)), jetzt: abfrage.jetzt });
  return async () => {
    if (geplant.size === 0) return [];
    try {
      return await pruefung();
    } catch {
      return [...geplant.keys()];
    }
  };
}

export function makePgBossQueue({
  connectionString,
  schema = DEFAULT_SCHEMA,
  clock,
  logger = console,
  poolMax = POOL_MAX,
  bossOptions = {},
}: PgBossQueueOptionen = {}): PgBossQueue {
  if (!bossOptions.db && (typeof connectionString !== "string" || connectionString === ""))
    throw new Error(
      "pg-boss-Queue braucht DATABASE_URL (direkte Verbindung, kein Transaktions-Pooler)",
    );
  let starting: Promise<PgBoss> | null = null;
  const ensured = new Map<string, Promise<void>>();
  const belegt = new Map<string, number>();
  const geplant: GeplanteZeitplaene = new Map();
  const jetzt = () => (clock ? clock.now() : jetztMs());

  function verbinde() {
    starting ??= createBoss({
      connectionString,
      schema,
      poolMax,
      clock,
      logger,
      bossOptions,
    }).catch((err: unknown) => {
      starting = null;
      throw err;
    });
    return starting;
  }

  function legeEinmalAn(instance: PgBoss, kind: string): Promise<void> {
    const vorhanden = ensured.get(kind);
    if (vorhanden) return vorhanden;
    const anlage = ensureQueue(instance, kind).catch((err: unknown) => {
      ensured.delete(kind);
      throw err;
    });
    ensured.set(kind, anlage);
    return anlage;
  }

  async function start(arten: readonly string[] = []): Promise<PgBoss> {
    const instance = await verbinde();
    for (const kind of arten) await legeEinmalAn(instance, kind);
    return instance;
  }

  async function enqueue({ kind, payload, idempotencyKey }: Auftrag): Promise<string | null> {
    requireIdempotencyKey(idempotencyKey);
    const instance = await verbinde();
    await legeEinmalAn(instance, kind);
    const id = await instance.send(
      kind,
      { payload, idempotencyKey },
      { singletonKey: idempotencyKey },
    );
    if (id) return publicId(kind, id);
    const [existing] = await instance.findJobs<JobDaten>(kind, { key: idempotencyKey });
    return existing ? publicId(kind, existing.id) : null;
  }

  async function drain(handler: Handler, art?: string, optionen: DrainOptionen = {}): Promise<number> {
    const instance = await verbinde();
    let processed = 0;
    for (const kind of await workQueueNames(instance))
      if (art === undefined || kind === art) processed += await drainKind(instance, kind, { handler, belegt, ...optionen });
    return processed;
  }

  async function plane(name: string, intervallMs: number, lauf: Lauf | LaufMitMeldung): Promise<void> {
    const eintrag = normalisiereLauf(lauf);
    const cron = cronFuerTakt(intervallMs);
    const instance = await verbinde();
    const queueName = ZEITPLAN_PRAEFIX + name;
    await ensureZeitplanQueue(instance, queueName);
    await instance.schedule(queueName, cron);
    await instance.work(queueName, { pollingIntervalSeconds: ZEITPLAN_ABRUF_SEKUNDEN }, () => fuehreLaufAus(eintrag));
    geplant.set(name, { intervallMs, seitMs: jetzt() });
  }

  async function warteschlangeZustand() {
    const instance = await verbinde();
    const jetztMs = jetzt();
    const zustaende = [];
    for (const kind of await workQueueNames(instance)) {
      const offen = await wartendeJeArt(instance, schema, kind);
      zustaende.push({
        art: kind,
        laenge: offen.laenge,
        aeltesteSekunden: (jetztMs - (offen.aeltesteMs ?? jetztMs)) / MS_JE_SEKUNDE,
      });
    }
    return zustaende;
  }

  async function stop() {
    if (!starting) return;
    const instance = await starting.catch(() => null);
    starting = null;
    ensured.clear();
    if (instance) await instance.stop({ graceful: true, timeout: STOP_TIMEOUT_MS, close: true });
  }

  return { enqueue, drain, plane, ueberfaellige: makeUeberfaellige(geplant, { schema, verbinde, jetzt }), warteschlangeZustand, start, stop };
}
