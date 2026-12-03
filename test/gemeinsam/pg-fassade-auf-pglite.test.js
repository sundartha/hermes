import assert from "node:assert/strict";
import { test } from "node:test";

import * as pgHelfer from "../pg-helpers.js";

const MANDANT_A = "t_fassade_a";
const MANDANT_B = "t_fassade_b";
const ZWEI = 2;
const KEINE = 0;

const anruf = (tenantId) => ({ direction: "outbound", from: "+4930111111", to: "+4930222222", tenantId });

async function mitMandanten(db) {
  for (const id of [MANDANT_A, MANDANT_B]) await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [id]);
}

const fassade = await pgHelfer.oeffneFassadeAufPglite();

test("Fassade auf pglite: ein ueber die Fassade angelegter Anruf steht danach als Zeile in Postgres", async () => {
  const { speicher, db } = fassade;
  await mitMandanten(db);
  const eigene = (text) => db.query(text, [[MANDANT_A, MANDANT_B]]);
  const vorher = await eigene("SELECT id FROM call WHERE tenant_id = ANY($1)");
  assert.equal(vorher.rows.length, KEINE);
  const a = speicher.createCall(anruf(MANDANT_A));
  const b = speicher.createCall(anruf(MANDANT_B));
  await speicher.persistCall(a.id);
  await speicher.persistCall(b.id);
  const nachher = await eigene("SELECT id, tenant_id FROM call WHERE tenant_id = ANY($1)");
  assert.deepEqual(
    nachher.rows.map(({ id, tenant_id: mandant }) => [id, mandant]).sort(),
    [[a.id, MANDANT_A], [b.id, MANDANT_B]].sort(),
  );
});

test("Fassade auf pglite: der Berichts-Leser der Fassade liefert die Anrufe aller Mandanten aus Postgres", async () => {
  const { speicher } = fassade;
  const anrufe = await speicher.speicherBereiche(speicher).berichtAnrufe.anrufeFuerBericht();
  const unsere = anrufe.filter(({ tenantId }) => [MANDANT_A, MANDANT_B].includes(tenantId));
  assert.equal(unsere.length, ZWEI);
  assert.deepEqual(unsere.map(({ tenantId }) => tenantId).sort(), [MANDANT_A, MANDANT_B]);
});
