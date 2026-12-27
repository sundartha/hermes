const ZUSTAND_SQL = `SELECT CASE
    WHEN state IN ('created', 'retry') THEN 'queued'
    WHEN state = 'completed' THEN 'done'
    ELSE state::text
  END AS zustand
  FROM pgboss.job WHERE name = $1 AND id = $2`;

export async function zustandInPgBoss(db, kennung) {
  const { rows } = await db.abfragen(ZUSTAND_SQL, kennung.split("/"));
  return rows[0]?.zustand ?? null;
}

export function mitAusgang(queue) {
  const ausgaenge = new Map();
  const drain = (handler, ...angaben) =>
    queue.drain(async (job) => {
      try {
        const ergebnis = await handler(job);
        ausgaenge.set(job.id, "done");
        return ergebnis;
      } catch (fehler) {
        ausgaenge.set(job.id, "failed");
        throw fehler;
      }
    }, ...angaben);
  return { queue: { ...queue, drain }, ausgang: (kennung) => ausgaenge.get(kennung) ?? "nicht gelaufen" };
}
