import assert from "node:assert/strict";
import { test } from "node:test";

import * as dienstSpeicher from "../../src/store.js";
import { legeMandantAn, makePgStore, makePgTestStore, oeffneFassadeAufPglite } from "../pg-helpers.js";

const MANDANT = "tenant_auftrag";
const NUMMER = "num_auftrag";
const JOB = "job_auftrag";
const ALT = "alt-host:00000000-0000-4000-8000-0000000000c3";
const NEU = "neu-host:00000000-0000-4000-8000-0000000000d4";

async function legeGescheitertenAuftragAn(db) {
  await db.query("INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, 'telnyx', 'provisioning', 'US')", [NUMMER, MANDANT]);
  await db.query(
    "INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, created_at, instanz) VALUES ($1, $2, $3, 'provision_number', 'failed', 'schluessel_a', 0, now(), $4)",
    [JOB, MANDANT, NUMMER, ALT],
  );
}

async function aufbau() {
  const { store: a, runner, db } = await makePgTestStore();
  await legeMandantAn(a, MANDANT);
  await a.ensureTenant(MANDANT);
  await legeGescheitertenAuftragAn(db);
  await a.init();
  const andere = makePgStore(runner);
  await andere.init();
  await db.query("UPDATE provisioning_job SET status = 'queued', attempts = 1, last_error = 'Fehler vorher' WHERE id = $1", [JOB]);
  return { a, andere, db };
}

const auftragVon = (store) => store.load().provisioningJobs.find((auftrag) => auftrag.id === JOB);

async function uebernehmen(store) {
  const { nummernkauf } = dienstSpeicher.speicherBereiche(store);
  assert.equal(await nummernkauf.uebernimmAuftrag({ tenantId: MANDANT, jobId: JOB, alt: ALT, neu: NEU }), true);
  const { status, attempts, lastError } = auftragVon(store);
  assert.deepEqual({ status, attempts, lastError }, { status: "queued", attempts: 1, lastError: "Fehler vorher" });
}

async function andereBeendet(andere) {
  Object.assign(auftragVon(andere), { status: "done", attempts: 2, lastError: "Fehler der anderen" });
  await andere.save();
}

async function zeileIn(db) {
  const { rows } = await db.query("SELECT status, attempts, last_error FROM provisioning_job WHERE id = $1", [JOB]);
  return rows[0];
}

async function speichertNachDerAnderen({ vorDerUebernahme = () => {}, eigeneAenderung = () => {} } = {}) {
  const { a, andere, db } = await aufbau();
  vorDerUebernahme(a);
  await uebernehmen(a);
  await andereBeendet(andere);
  eigeneAenderung(auftragVon(a));
  await a.save();
  return zeileIn(db);
}

test("Auftrags-Uebernahme: Status, Versuche und Fehler einer anderen Instanz bleiben beim Speichern stehen", async () => {
  const zeile = await speichertNachDerAnderen();
  assert.deepEqual(zeile, { status: "done", attempts: 2, last_error: "Fehler der anderen" });
});

test("Auftrags-Uebernahme: ein vorher unbekannter Auftrag setzt den Stand einer anderen Instanz nicht zurueck", async () => {
  const zeile = await speichertNachDerAnderen({
    vorDerUebernahme: (a) => a.load().provisioningJobs.splice(0),
  });
  assert.deepEqual(zeile, { status: "done", attempts: 2, last_error: "Fehler der anderen" });
});

test("Auftrags-Uebernahme: nur die nach der Uebernahme selbst geaenderte Spalte wird geschrieben", async () => {
  const zeile = await speichertNachDerAnderen({
    eigeneAenderung: (auftrag) => Object.assign(auftrag, { lastError: "eigener Fehler" }),
  });
  assert.deepEqual(zeile, { status: "done", attempts: 2, last_error: "eigener Fehler" });
});

test("Auftrags-Uebernahme: der Speicher des laufenden Dienstes reicht auftragAlsGelesen weiter", async () => {
  await oeffneFassadeAufPglite();
  assert.equal(typeof dienstSpeicher.auftragAlsGelesen, "function");
  const auftrag = { id: "job_x" };
  assert.equal(dienstSpeicher.auftragAlsGelesen(auftrag), auftrag);
});
