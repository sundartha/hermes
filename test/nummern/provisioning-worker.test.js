import { test } from "node:test";
import assert from "node:assert/strict";
import { makeMemoryQueue } from "../../src/nummern/eingang.ts";
import { mitAusgang, zustandInPgBoss } from "../gemeinsam/auftrag-ausgang.js";
import { neueUhr, pgBossUmgebung } from "../gemeinsam/pgboss-umgebung.js";
import { fakeProvisioner, fakeBilling } from "../helpers.js";
import { kaufAn, nummerZumKaufen } from "./kauf-hilfen.js";
import { NUMBER_STATUS, PROVISIONING_JOB_STATUS } from "../../src/begriffe/nummern.ts";
import { PROVISION_NUMBER_JOB } from "../../src/begriffe/nummern-vergabe.ts";

const ARGS = { countryCode: "US", connectionId: "conn_1" };

const auftragFuer = (numberId) => ({ kind: PROVISION_NUMBER_JOB, payload: { numberId }, idempotencyKey: `provision_${numberId}` });

test("enqueue -> drain -> active: Number aktiv, e164 gesetzt, Job 'done'", async () => {
  const { kaufen, nummer, numberId } = await nummerZumKaufen();
  const { queue, ausgang } = mitAusgang(makeMemoryQueue());
  const queueJobId = queue.enqueue(auftragFuer(numberId));

  const processed = await queue.drain(() => kaufen({ provisioner: fakeProvisioner(), opts: ARGS }));

  assert.equal(processed, 1);
  const num = await nummer();
  assert.equal(num.status, NUMBER_STATUS.ACTIVE);
  assert.equal(num.e164, "+12025550101");
  assert.equal(ausgang(queueJobId), PROVISIONING_JOB_STATUS.DONE, "Adapter-Job 'done'");
});

test("Worker nur fuer 'provisioning': andere Zustaende -> skipped, KEIN Provider-Call", async () => {
  const { kaufen } = await nummerZumKaufen();
  const prov = fakeProvisioner();
  await kaufen({ provisioner: prov, opts: ARGS });
  prov.log.length = 0;

  const result = await kaufen({ provisioner: prov, opts: ARGS });

  assert.deepEqual(result, { skipped: true, status: NUMBER_STATUS.ACTIVE });
  assert.deepEqual(prov.log, [], "kein Provider-Call fuer eine Nummer, die nicht provisioning ist");
});

test("Idempotenz: doppeltes enqueue = ein Job; zweiter drain ist No-op (kein Doppelkauf)", async () => {
  const { kaufen, numberId } = await nummerZumKaufen();
  const queue = makeMemoryQueue();
  const prov = fakeProvisioner();
  const id1 = queue.enqueue(auftragFuer(numberId));
  const id2 = queue.enqueue(auftragFuer(numberId));
  assert.equal(id1, id2, "gleicher idempotencyKey -> derselbe Job (kein Duplikat)");

  await queue.drain(() => kaufen({ provisioner: prov, opts: ARGS }));
  const processedAgain = await queue.drain(() => kaufen({ provisioner: prov, opts: ARGS }));

  assert.equal(processedAgain, 0, "Job ist 'done' -> drain verarbeitet ihn nicht erneut");
  assert.equal(prov.log.filter((l) => l.startsWith("order")).length, 1, "order GENAU einmal");
});

const KEIN_TEXT = 7;

test("Queue: enqueue ohne, mit leerem oder mit nicht-textlichem idempotencyKey wird abgewiesen statt still verworfen", async () => {
  const queue = makeMemoryQueue();
  const ohneSchluessel = { kind: PROVISION_NUMBER_JOB, payload: { numberId: "num_a" } };
  const abgewiesen = { name: "TypeError", message: /idempotencyKey/ };
  assert.throws(() => queue.enqueue(ohneSchluessel), abgewiesen);
  assert.throws(() => queue.enqueue({ ...ohneSchluessel, idempotencyKey: "" }), abgewiesen);
  assert.throws(() => queue.enqueue({ ...ohneSchluessel, idempotencyKey: KEIN_TEXT }), abgewiesen);
  assert.throws(() => queue.enqueue({ ...ohneSchluessel, idempotencyKey: null }), abgewiesen);

  const jobId = queue.enqueue({ ...ohneSchluessel, idempotencyKey: "provision_num_a" });
  const verarbeitet = [];
  await queue.drain((job) => verarbeitet.push(job.id));
  assert.deepEqual(verarbeitet, [jobId], "nur der Job mit Schluessel liegt in der Queue");
  assert.match(jobId, /^job_[0-9a-z]+$/, "Kennung: Praefix job_ und Suffix ohne Punkt");
});

test("payment-off byte-identisch: ohne billing -> active, kein Hold/Capture", async () => {
  const { kaufen, nummer, numberId } = await nummerZumKaufen();
  const prov = fakeProvisioner();

  await kaufen({ provisioner: prov, opts: ARGS });

  const num = await nummer();
  assert.equal(num.status, NUMBER_STATUS.ACTIVE);
  assert.deepEqual(prov.log, ["search:US", `order:+12025550101:hermes-${numberId}`]);
});

test("K1-7: nach Absturz nach dem Kauf stellt pg-boss den Auftrag erneut zu, der Marker verhindert den zweiten Kauf", async (t) => {
  const clock = neueUhr();
  const umgebung = await pgBossUmgebung(t, { clock });
  const { db, queue } = umgebung;
  const { kaufen, nummer, numberId } = await nummerZumKaufen();
  const prov = fakeProvisioner();
  const queueId = await queue.enqueue(auftragFuer(numberId));

  await queue.drain(() => kaufen({ provisioner: prov, opts: ARGS }));
  assert.equal((await nummer()).status, NUMBER_STATUS.ACTIVE);
  await db.abfragen(
    "UPDATE pgboss.job SET state = 'active', completed_on = NULL, started_on = to_timestamp($1 / 1000.0) WHERE name = $2",
    [clock.now(), PROVISION_NUMBER_JOB],
  );
  await clock.tick(30 * 60 * 1000);
  const ergebnisse = [];
  const verarbeitet = await queue.drain(async () => ergebnisse.push(await kaufen({ provisioner: prov, opts: ARGS })));

  assert.equal(verarbeitet, 1, "der Auftrag wird nach dem Absturz erneut zugestellt");
  assert.deepEqual(ergebnisse, [{ skipped: true, status: NUMBER_STATUS.ACTIVE }]);
  assert.equal(prov.orderCalls.length, 1, "Nummernkauf genau einmal");
  assert.equal(await zustandInPgBoss(db, queueId), PROVISIONING_JOB_STATUS.DONE);
});

test("K1-8: ein erneutes enqueue nach erledigtem Auftrag kauft keine zweite Nummer", async (t) => {
  const umgebung = await pgBossUmgebung(t);
  const { queue } = umgebung;
  const { kaufen, numberId } = await nummerZumKaufen();
  const prov = fakeProvisioner();

  for (let mal = 0; mal < 2; mal += 1) {
    await queue.enqueue(auftragFuer(numberId));
    await queue.drain(() => kaufen({ provisioner: prov, opts: ARGS }));
  }

  assert.equal(prov.orderCalls.length, 1, "Nummernkauf genau einmal");
});

test("Nummernkauf-Auftrag: Landescode und Anschluss kommen mit den Abhaengigkeiten in einem dritten Argument, ohne Reservierung", async () => {
  const { kaufen, nummer } = await nummerZumKaufen();
  const prov = fakeProvisioner();
  const billing = fakeBilling();

  const ergebnis = await kaufen({ provisioner: prov, billing, opts: { ...ARGS, connectionId: "conn_9" } });

  assert.equal(ergebnis.number.status, NUMBER_STATUS.ACTIVE);
  assert.equal((await nummer()).e164, "+12025550101");
  assert.equal(prov.log[0], "search:US");
  assert.equal(prov.orderCalls[0].connectionId, "conn_9");
  assert.deepEqual(billing.log, [], "der Nummernkauf reserviert und bucht nichts");
});

test("Nummernkauf-Auftrag: unbekannte Nummer wird uebersprungen, ohne Anbieteraufruf", async () => {
  const { store } = await nummerZumKaufen();
  const prov = fakeProvisioner();

  const ergebnis = await kaufAn(store)({ numberId: "num_gibt_es_nicht", tenantId: "t_user1" }, { provisioner: prov, opts: ARGS });

  assert.deepEqual(ergebnis, { skipped: true, status: null });
  assert.deepEqual(prov.log, []);
});
