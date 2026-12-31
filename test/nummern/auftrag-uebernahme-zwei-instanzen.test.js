import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "tenant_auftrag";
const NUMMER = "num_auftrag";
const JOB = "job_auftrag";
const ALT = "alt-host:00000000-0000-4000-8000-0000000000c3";
const NEU = "neu-host:00000000-0000-4000-8000-0000000000d4";

async function aufbau() {
  const { store: a, db } = await makePgTestStore();
  await legeMandantAn(a, MANDANT);
  await a.ensureTenant(MANDANT);
  await db.query("INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, 'telnyx', 'provisioning', 'US')", [NUMMER, MANDANT]);
  await db.query(
    "INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, created_at, instanz, last_error) VALUES ($1, $2, $3, 'provision_number', 'queued', 'schluessel_a', 1, now(), $4, 'Fehler vorher')",
    [JOB, MANDANT, NUMMER, ALT],
  );
  return { a, db };
}

const uebernimmAuftrag = (store) => speicherBereiche(store).nummernkauf.uebernimmAuftrag({ tenantId: MANDANT, jobId: JOB, alt: ALT, neu: NEU });

async function zeileIn(db) {
  const { rows } = await db.query("SELECT status, attempts, last_error, instanz FROM provisioning_job WHERE id = $1", [JOB]);
  return rows[0];
}

test("Auftrags-Uebernahme: die neue Instanz steht in der Datenbank, Status, Versuche und Fehler bleiben", async () => {
  const { a, db } = await aufbau();

  assert.equal(await uebernimmAuftrag(a), true);

  assert.deepEqual(await zeileIn(db), { status: "queued", attempts: 1, last_error: "Fehler vorher", instanz: NEU });
});
