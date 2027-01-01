import assert from "node:assert/strict";
import { test } from "node:test";

import { liestUeber, mitschreibenderRunner, zugriffeDerAbfragen } from "../gemeinsam/abfrageplan.js";
import { makePgStore, neueHermesDatenbank, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const GROSSZUEGIGE_FRIST_MS = 60_000;
const MIT_AUFTRAG = ["t_offen_0", "t_offen_2", "t_offen_3"];

const runnerFuer = (db) => ({
  withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
});

const offeneAuftraegeVon = async (store) => (await store.ladeFremdeOffeneAuftraege("inst_dieser_server")).kandidaten;

const kontext = (db, mandant) => db.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);

async function mandantenAnlegen(db, anzahl) {
  for (let nr = 0; nr < anzahl; nr += 1) {
    const id = `t_offen_${nr}`;
    await kontext(db, id);
    await db.query("INSERT INTO tenant (id, status, idp_subject, country) VALUES ($1, 'active', $1, 'US')", [id]);
  }
}

async function auftragAnlegen(db, mandant, { status = "queued", instanz = null } = {}) {
  await kontext(db, mandant);
  await db.query("INSERT INTO number (id, tenant_id, provider, status) VALUES ($1, $2, 'telnyx', 'provisioning')", [`num_${mandant}`, mandant]);
  await db.query(
    `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, instanz)
     VALUES ($1, $2, $3, 'provision_number', $4, $5, $6)`,
    [`job_${mandant}`, mandant, `num_${mandant}`, status, `key_${mandant}`, instanz],
  );
}

async function aufbau(anzahl) {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const store = makePgStore(runnerFuer(db), { einstellungenFristMs: GROSSZUEGIGE_FRIST_MS });
  await store.init();
  await mandantenAnlegen(db, anzahl);
  return { db, offeneAuftraege: () => offeneAuftraegeVon(store) };
}

test("offene Auftraege mehrerer Mandanten werden je mit dem richtigen Mandanten, der Nummer und der Instanz geliefert, erledigte nicht", async () => {
  const { db, offeneAuftraege } = await aufbau(5);
  assert.deepEqual(await offeneAuftraege(), []);
  for (const mandant of MIT_AUFTRAG) await auftragAnlegen(db, mandant, { instanz: `inst_${mandant}` });
  await auftragAnlegen(db, "t_offen_4", { status: "done" });
  const offene = await offeneAuftraege();
  assert.deepEqual(
    offene.map(({ job, nummer, instanz }) => [job.tenantId, job.id, job.status, nummer.id, instanz]).sort(),
    MIT_AUFTRAG.map((mandant) => [mandant, `job_${mandant}`, "queued", `num_${mandant}`, `inst_${mandant}`]),
  );
});

test("ein offener Auftrag kommt mit Versuchen, letztem Fehler und Zeitpunkt, auch wenn Instanz, Anbieter und Land der Nummer leer sind", async () => {
  const { db, offeneAuftraege } = await aufbau(1);
  await kontext(db, "t_offen_0");
  await db.query("INSERT INTO number (id, tenant_id, status) VALUES ('num_alt', 't_offen_0', 'provisioning')");
  await db.query(
    `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, last_error, created_at)
     VALUES ('job_alt', 't_offen_0', 'num_alt', 'provision_number', 'queued', 'key_alt', 2, 'Anbieter nicht erreichbar', '2026-11-02T10:00:00+01:00')`,
  );
  assert.deepEqual(await offeneAuftraege(), [
    {
      job: {
        id: "job_alt",
        tenantId: "t_offen_0",
        numberId: "num_alt",
        kind: "provision_number",
        status: "queued",
        idempotencyKey: "key_alt",
        attempts: 2,
        lastError: "Anbieter nicht erreichbar",
        createdAt: "2026-11-02T09:00:00.000Z",
      },
      nummer: {
        id: "num_alt",
        tenantId: "t_offen_0",
        e164: null,
        status: "provisioning",
        provider: null,
        country: null,
        providerNumberId: null,
        providerAgentPhoneNumberId: null,
      },
      instanz: null,
    },
  ]);
});

test("wechselt ein Auftrag von queued auf einen anderen Status, wird er nicht mehr geliefert", async () => {
  const { db, offeneAuftraege } = await aufbau(3);
  await auftragAnlegen(db, "t_offen_1");
  assert.equal((await offeneAuftraege()).length, 1);
  await kontext(db, "t_offen_1");
  await db.query("UPDATE provisioning_job SET status = 'done' WHERE id = 'job_t_offen_1'");
  assert.deepEqual(await offeneAuftraege(), []);
  await db.query("UPDATE provisioning_job SET status = 'queued' WHERE id = 'job_t_offen_1'");
  assert.equal((await offeneAuftraege()).length, 1);
  await db.query("DELETE FROM provisioning_job WHERE id = 'job_t_offen_1'");
  assert.deepEqual(await offeneAuftraege(), []);
});

test("ein anderer Mandant sieht den offenen Auftrag nicht, der eigene schon", async () => {
  const { db } = await aufbau(2);
  await auftragAnlegen(db, "t_offen_1");
  const sichtbar = async (mandant) => {
    await kontext(db, mandant);
    return (await db.query("SELECT id FROM provisioning_job")).rows;
  };
  assert.deepEqual(await sichtbar("t_offen_0"), []);
  assert.deepEqual(await sichtbar("t_offen_1"), [{ id: "job_t_offen_1" }]);
});

test("Bei 4.000 Auftraegen findet Hermes die Kunden mit offenem Auftrag ueber den Index der offenen Auftraege, ohne die erledigten zu lesen", async () => {
  const db = await neueHermesDatenbank();
  await db.query("INSERT INTO tenant (id, status) SELECT 'k-' || n, 'active' FROM generate_series(1, 200) AS n");
  await db.query(`INSERT INTO number (id, tenant_id, provider, status)
    SELECT 'num-' || n, 'k-' || (n % 200 + 1), 'telnyx', 'provisioning' FROM generate_series(1, 4000) AS n`);
  await db.query(`INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key)
    SELECT 'job-' || n, 'k-' || (n % 200 + 1), 'num-' || n, 'provision_number', CASE WHEN n IN (7, 8) THEN 'queued' ELSE 'done' END, 'key-' || n
    FROM generate_series(1, 4000) AS n`);
  await db.query("ANALYZE provisioning_job");
  const { runner, gesendeteAbfragen } = mitschreibenderRunner(db);
  const store = makePgStore(runner, { einstellungenFristMs: GROSSZUEGIGE_FRIST_MS });
  const { ergebnis, abfragen } = await gesendeteAbfragen(() => offeneAuftraegeVon(store));
  assert.deepEqual(ergebnis.map(({ job }) => [job.tenantId, job.id]), [["k-8", "job-7"], ["k-9", "job-8"]]);
  const [kundensuche] = await zugriffeDerAbfragen(db, abfragen, "provisioning_job");
  liestUeber([kundensuche], "provisioning_job_offen_tenant_idx", "Suche nach Kunden mit offenem Auftrag");
});
