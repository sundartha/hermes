import { test } from "node:test";
import assert from "node:assert/strict";
import { neueUhr, pgBossUmgebung } from "../gemeinsam/pgboss-umgebung.js";

const KIND = "provision_number";
const SEKUNDE_MS = 1000;
const ALTER_S = 90;

const auftrag = (nummer) => ({
  kind: KIND,
  payload: { numberId: `num_${nummer}`, to: "+4915112345678", tenantId: "tenant_geheim" },
  idempotencyKey: `agg_${nummer}`,
});

test("AGG-3: nur created und retry zählen als wartend, das Alter kommt vom ältesten wartenden", async (t) => {
  const uhr = neueUhr();
  const { queue, db } = await pgBossUmgebung(t, { clock: uhr });
  const start = uhr.now();
  const ids = [];
  for (const nummer of [0, 1, 2, 3, 4, 5, 6]) {
    await uhr.setTime(start + nummer * SEKUNDE_MS * ALTER_S);
    ids.push(await queue.enqueue(auftrag(nummer)));
  }
  const zustaende = ["completed", "active", "failed", "cancelled", "retry", "created", "created"];
  for (const [i, zustand] of zustaende.entries())
    await db.abfragen("UPDATE pgboss.job SET state = $1::pgboss.job_state WHERE id = $2::uuid", [zustand, ids[i].split("/")[1]]);
  await uhr.setTime(start + 10 * SEKUNDE_MS * ALTER_S);
  const [zustand] = await queue.warteschlangeZustand();
  assert.equal(zustand.laenge, 3);
  assert.equal(zustand.aeltesteSekunden, 6 * ALTER_S);
});

test("AGG-4: eine Art ohne wartende Aufträge meldet Länge 0 und Alter 0", async (t) => {
  const uhr = neueUhr();
  const { queue } = await pgBossUmgebung(t, { clock: uhr });
  await queue.enqueue(auftrag(1));
  await uhr.setTime(uhr.now() + ALTER_S * SEKUNDE_MS);
  await queue.drain(async () => undefined);
  assert.deepEqual(await queue.warteschlangeZustand(), [{ art: KIND, laenge: 0, aeltesteSekunden: 0 }]);
});

test("AGG-6: ein eigener Schemaname wird für die Messung übernommen", async (t) => {
  const { queue } = await pgBossUmgebung(t, { schema: "eigenes_schema" });
  await queue.enqueue(auftrag(1));
  const [zustand] = await queue.warteschlangeZustand();
  assert.equal(zustand.laenge, 1);
});
