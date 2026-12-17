import assert from "node:assert/strict";
import { test } from "node:test";

import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "tenant_au_a";
const ANDERER = "tenant_au_b";
const AUFTRAG = "job_au_a";
const FREMDER = "job_au_b";
const SPALTEN = `SELECT id, tenant_id, number_id, kind, status, idempotency_key, attempts, last_error, created_at
  FROM provisioning_job WHERE id = $1`;
const NUMMER_ANLEGEN = `INSERT INTO number (id, tenant_id, provider, status) VALUES ($1, $2, 'telnyx', 'provisioning')`;
const AUFTRAG_ANLEGEN = `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, last_error)
  VALUES ($1, $2, $3, 'provision_number', 'queued', $4, 0, NULL)`;

async function zweiInstanzen() {
  const { store: a, runner, db } = await makePgTestStore();
  await legeMandantAn(a, MANDANT);
  await legeMandantAn(a, ANDERER);
  await a.ensureTenant(MANDANT);
  await a.ensureTenant(ANDERER);
  await db.query(NUMMER_ANLEGEN, ["num_au_a", MANDANT]);
  await db.query(NUMMER_ANLEGEN, ["num_au_b", ANDERER]);
  await db.query(AUFTRAG_ANLEGEN, [AUFTRAG, MANDANT, "num_au_a", "schluessel_a"]);
  await db.query(AUFTRAG_ANLEGEN, [FREMDER, ANDERER, "num_au_b", "schluessel_b"]);
  await a.init();
  const b = makePgStore(runner);
  await b.init();
  const zeile = async (id = AUFTRAG) => (await db.query(SPALTEN, [id])).rows[0];
  return { a, b, db, zeile };
}

const auftragVon = (store, id = AUFTRAG) => store.load().provisioningJobs.find((job) => job.id === id);

async function erledigen(store) {
  Object.assign(auftragVon(store), { status: "done", attempts: 1, lastError: "kurz gestoert" });
  await store.save();
}

test("Status, Versuche und Fehler eines Auftrags stehen nach dem Speichern in der Zeile", async () => {
  const { a, zeile } = await zweiInstanzen();
  await erledigen(a);
  const stand = await zeile();
  assert.equal(stand.status, "done");
  assert.equal(stand.attempts, 1);
  assert.equal(stand.last_error, "kurz gestoert");
  assert.equal(stand.number_id, "num_au_a");
  assert.equal(stand.idempotency_key, "schluessel_a");
});

test("Ein geleerter Fehler wird in der Zeile geleert", async () => {
  const { a, zeile } = await zweiInstanzen();
  await erledigen(a);
  auftragVon(a).lastError = null;
  await a.save();
  assert.equal((await zeile()).last_error, null);
});

test("Eine Instanz mit veralteter Kopie setzt den Status der anderen Instanz beim Speichern nicht zurueck", async () => {
  const { a, b, zeile } = await zweiInstanzen();
  await erledigen(a);
  b.save();
  await b.drainFlushes();
  const stand = await zeile();
  assert.equal(stand.status, "done");
  assert.equal(stand.attempts, 1);
  assert.equal(stand.last_error, "kurz gestoert");
});

test("Eine Instanz mit veralteter Kopie schreibt nur den Fehler, den sie selbst geaendert hat", async () => {
  const { a, b, zeile } = await zweiInstanzen();
  await erledigen(a);
  auftragVon(b).lastError = "fremder Fehler";
  await b.save();
  const stand = await zeile();
  assert.equal(stand.last_error, "fremder Fehler");
  assert.equal(stand.status, "done");
  assert.equal(stand.attempts, 1);
  assert.equal(auftragVon(b).status, "queued");
});

test("Ein neuer Auftrag im Speicher wird beim Speichern mit allen Spalten angelegt", async () => {
  const { a, db } = await zweiInstanzen();
  await db.query(NUMMER_ANLEGEN, ["num_au_neu", MANDANT]);
  a.load().provisioningJobs.push({
    id: "job_au_neu",
    tenantId: MANDANT,
    numberId: "num_au_neu",
    kind: "provision_number",
    status: "queued",
    idempotencyKey: "schluessel_neu",
    attempts: 2,
    lastError: "erster Versuch",
    createdAt: "2026-11-01T10:00:00.000Z",
  });
  await a.save();
  const { rows } = await db.query(SPALTEN, ["job_au_neu"]);
  assert.equal(rows[0].tenant_id, MANDANT);
  assert.equal(rows[0].number_id, "num_au_neu");
  assert.equal(rows[0].kind, "provision_number");
  assert.equal(rows[0].status, "queued");
  assert.equal(rows[0].idempotency_key, "schluessel_neu");
  assert.equal(rows[0].attempts, 2);
  assert.equal(rows[0].last_error, "erster Versuch");
  assert.equal(new Date(rows[0].created_at).toISOString(), "2026-11-01T10:00:00.000Z");
});

test("Die Aenderung des Auftrags eines Mandanten beruehrt die Zeile eines anderen Mandanten nicht", async () => {
  const { a, zeile } = await zweiInstanzen();
  await erledigen(a);
  const fremd = await zeile(FREMDER);
  assert.equal(fremd.status, "queued");
  assert.equal(fremd.attempts, 0);
  assert.equal(fremd.tenant_id, ANDERER);
});

test("Ein Auftrag mit der Kennung eines fremden Mandanten ueberschreibt dessen Zeile nicht", async () => {
  const { a, zeile } = await zweiInstanzen();
  const fremd = auftragVon(a, FREMDER);
  Object.assign(fremd, { tenantId: MANDANT, status: "failed" });
  await a.save();
  const stand = await zeile(FREMDER);
  assert.equal(stand.status, "queued");
  assert.equal(stand.tenant_id, ANDERER);
});

test("Ein Schreibfehler laesst die Aenderung beim naechsten Speichern erneut versuchen", async () => {
  const { a, db, zeile } = await zweiInstanzen();
  await db.exec("ALTER TABLE provisioning_job RENAME TO provisioning_job_weg");
  auftragVon(a).status = "failed";
  a.save();
  await assert.rejects(a.drainFlushes());
  await db.exec("ALTER TABLE provisioning_job_weg RENAME TO provisioning_job");
  await a.save();
  assert.equal((await zeile()).status, "failed");
});
