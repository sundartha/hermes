import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store.js";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "tenant_uebernahme";
const NUMMER = "num_uebernahme";
const JOB = "job_uebernahme";
const ALT = "alt-host:00000000-0000-4000-8000-0000000000a1";
const NEU = "neu-host:00000000-0000-4000-8000-0000000000b2";
const LESEN = "SELECT status, provider_agent_phone_number_id AS agent FROM number WHERE id = $1";

async function aufbau() {
  const { store: a, runner, db } = await makePgTestStore();
  await legeMandantAn(a, MANDANT);
  await a.ensureTenant(MANDANT);
  await db.query("INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, 'telnyx', 'requested', 'US')", [NUMMER, MANDANT]);
  await db.query(
    "INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, created_at, instanz) VALUES ($1, $2, $3, 'provision_number', 'queued', 'schluessel_u', 0, now(), $4)",
    [JOB, MANDANT, NUMMER, ALT],
  );
  await a.init();
  const andere = makePgStore(runner);
  await andere.init();
  return { a, andere, db };
}

const statusIn = async (db) => {
  const { rows } = await db.query(LESEN, [NUMMER]);
  return rows[0].status;
};
const nummerVon = (store) => store.load().numbers.find((nummer) => nummer.id === NUMMER);

const uebernimmAuftrag = (store) => {
  const { nummernkauf } = speicherBereiche(store);
  return nummernkauf.uebernimmAuftrag({ tenantId: MANDANT, jobId: JOB, alt: ALT, neu: NEU });
};

async function uebernehmen(a, db) {
  await db.query("UPDATE number SET status = 'provisioning' WHERE id = $1", [NUMMER]);
  const ergebnis = await uebernimmAuftrag(a);
  assert.equal(ergebnis, true);
  assert.equal(nummerVon(a).status, "provisioning");
}

test("Uebernahme: eine Spalte, die eine andere Instanz danach aendert, wird beim Speichern nicht zurueckgesetzt", async () => {
  const { a, db } = await aufbau();
  await uebernehmen(a, db);
  await db.query("UPDATE number SET status = 'active' WHERE id = $1", [NUMMER]);
  nummerVon(a).providerAgentPhoneNumberId = "phnum_a";
  await a.save();
  const { rows } = await db.query(LESEN, [NUMMER]);
  assert.equal(rows[0].status, "active");
  assert.equal(rows[0].agent, "phnum_a");
});

test("Uebernahme: eine Spalte, die diese Instanz nach der Uebernahme selbst aendert, wird geschrieben", async () => {
  const { a, db } = await aufbau();
  await uebernehmen(a, db);
  nummerVon(a).status = "failed";
  await a.save();
  assert.equal(await statusIn(db), "failed");
});

test("Uebernahme: ein Auftrag ohne Nummer im Speicher legt die gelesene Nummer neu an", async () => {
  const { a, db } = await aufbau();
  a.load().numbers.length = 0;
  await db.query("UPDATE number SET status = 'provisioning' WHERE id = $1", [NUMMER]);
  assert.equal(await uebernimmAuftrag(a), true);
  assert.equal(nummerVon(a).status, "provisioning");
  await db.query("UPDATE number SET status = 'active' WHERE id = $1", [NUMMER]);
  await a.save();
  assert.equal(await statusIn(db), "active");
});

test("Uebernahme: ein Auftrag ohne Nummer in der Datenbank wird trotzdem uebernommen und bleibt im Speicher", async () => {
  const { a, db } = await aufbau();
  await db.query("ALTER TABLE provisioning_job DROP CONSTRAINT provisioning_job_number_id_fkey");
  await db.query("UPDATE provisioning_job SET number_id = 'num_fehlt' WHERE id = $1", [JOB]);
  const zustand = a.load();
  const vorher = zustand.numbers.length;
  assert.equal(await uebernimmAuftrag(a), true);
  assert.equal(zustand.numbers.length, vorher);
  assert.equal(zustand.provisioningJobs.find((auftrag) => auftrag.id === JOB).id, JOB);
});
