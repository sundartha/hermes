import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { seedCall } from "../helpers.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";

const ALT = `alt-host:${randomUUID()}`;
const FREMDER = `fremd-host:${randomUUID()}`;
const LAUF = randomUUID();
const MANDANT = seedCall().tenantId;

const EINFUEGEN_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, max_duration_s, instanz)
  VALUES ($1, $2, 'token', 'outbound', $3, now()::text, 3600, $4)`;

test("Eintragung: unter dem Postgres-Speicher wechselt ein aktiver Anruf nur beim erwarteten Besitzer, einmal und nur solange er aktiv ist", async () => {
  const { speicher, db } = await oeffneFassadeAufPglite();
  const { eigene } = await speicher.besitzLage();
  const anrufe = [
    [`call_pg_alt_${LAUF}`, "active", ALT],
    [`call_pg_ohne_${LAUF}`, "active", null],
    [`call_pg_beendet_${LAUF}`, "completed", ALT],
  ];
  for (const [id, status, instanz] of anrufe) await db.query(EINFUEGEN_SQL, [id, MANDANT, status, instanz]);
  const besitzerVon = async (id) => {
    const { rows } = await db.query("SELECT instanz FROM call WHERE id = $1", [id]);
    return rows[0].instanz;
  };
  const uebernimm = (callId, alt) => speicher.uebernimmAnruf({ callId, tenantId: MANDANT, alt });
  assert.equal(await uebernimm(`call_pg_alt_${LAUF}`, FREMDER), false);
  assert.equal(await besitzerVon(`call_pg_alt_${LAUF}`), ALT);
  assert.equal(await uebernimm(`call_pg_alt_${LAUF}`, ALT), true);
  assert.equal(await besitzerVon(`call_pg_alt_${LAUF}`), eigene);
  assert.equal(await uebernimm(`call_pg_alt_${LAUF}`, ALT), false);
  assert.equal(await uebernimm(`call_pg_ohne_${LAUF}`, ALT), false);
  assert.equal(await uebernimm(`call_pg_ohne_${LAUF}`), true);
  assert.equal(await besitzerVon(`call_pg_ohne_${LAUF}`), eigene);
  assert.equal(await uebernimm(`call_pg_beendet_${LAUF}`, ALT), false);
  assert.equal(await besitzerVon(`call_pg_beendet_${LAUF}`), ALT);
  assert.equal(await uebernimm(`call_pg_unbekannt_${LAUF}`, ALT), false);
});
