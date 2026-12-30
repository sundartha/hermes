import { z } from "zod";
import { config } from "../../config.ts";
import { laufendeAdresse } from "../../utils/eingang.ts";
import { makeMemoryQueue } from "./adapters/memory/queue.ts";
import { makePgBossQueue } from "./adapters/pgboss/queue.ts";

const QUEUE_KONFIG = z.object({
  store: z.object({ queueBackend: z.string(), databaseUrl: z.string(), poolerUrl: z.string().optional() }),
});

function queueKonfig(): z.infer<typeof QUEUE_KONFIG> {
  return QUEUE_KONFIG.parse(config);
}

export function createQueue(
  options: Parameters<typeof makePgBossQueue>[0] = {},
): ReturnType<typeof makePgBossQueue> | ReturnType<typeof makeMemoryQueue> {
  const { store: speicher } = queueKonfig();
  if (speicher.queueBackend === "pgboss")
    return makePgBossQueue({ connectionString: laufendeAdresse(speicher), ...options });
  if (speicher.queueBackend === "memory") return makeMemoryQueue();
  throw new Error(`Unbekanntes QUEUE_BACKEND "${speicher.queueBackend}" (erlaubt: memory, pgboss)`);
}
