import assert from "node:assert/strict";
import { test } from "node:test";

import { aboAbgleichen } from "../../src/billing/eingang.ts";
import { createQueue, handleProvisionJob, makeProvisioningOrchestrator, resolveProvisionRetry } from "../../src/nummern/eingang.ts";
import { classifyQueuedProvisioningJobs, findNumber, speicherBereiche } from "../../src/store.js";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { fakeBilling } from "../helpers.js";
import { ABGLEICH_KONFIG } from "../helpers/abo-abgleich-mit-liste.js";
import { auftraegeIn, nummernIn, speicherMitNummern } from "../pg-helpers.js";

const KUNDE = "t_kunde_fehlt";
const NUMMER = "num_kunde_fehlt";
const AUFTRAG = { id: `job_${NUMMER}`, tenantId: KUNDE, numberId: NUMMER, attempts: 0, createdAt: "2026-12-01T08:00:00.000Z" };

const KUNDE_ENTFERNEN = `
  ALTER TABLE number DROP CONSTRAINT number_tenant_id_fkey;
  ALTER TABLE provisioning_job DROP CONSTRAINT provisioning_job_tenant_id_fkey;
  DELETE FROM tenant WHERE id = '${KUNDE}';`;

function nummernkaufMit(store) {
  const anfragen = [];
  const anbieter = {
    searchNumbers: async () => anfragen.push("suche") && [{ e164: "+12025550188" }],
    bestellungenZurReferenz: async () => [],
    orderNumber: async ({ e164 }) => anfragen.push("bestellung") && { e164, providerNumberId: "pn_1" },
  };
  const queue = createQueue();
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({ ...OHNE_EL_ZUGANG, paymentEnabled: false, provisioningEnabled: true }),
    queue,
    billing: fakeBilling(),
    metering: { recordNumberMonthMeter: () => {} },
    numberProvisioning: () => anbieter,
    handleProvisionJob,
    resolveProvisionRetry,
    audit: () => {},
    classifyQueuedProvisioningJobs,
    findNumber,
  });
  return { orchestrator, queue, anfragen };
}

async function bestand({ provisioningJobs = [], status = "provisioning" } = {}) {
  const { store, db } = await speicherMitNummern({
    numbers: [{ id: NUMMER, tenantId: KUNDE, status, country: "US" }],
    provisioningJobs,
  });
  return { store, db, kundeEntfernen: () => db.exec(KUNDE_ENTFERNEN) };
}

function fehlerMitlesen(t) {
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile.join(" ")));
  return zeilen;
}

test("Fehlt der Kunde in der Datenbank, legt der Nummernkauf keinen Auftrag an und meldet persist_error", async (t) => {
  fehlerMitlesen(t);
  const { store, db, kundeEntfernen } = await bestand();
  await kundeEntfernen();
  const { orchestrator, anfragen } = nummernkaufMit(store);

  assert.deepEqual(await orchestrator.queueProvisioning(NUMMER, KUNDE), { ok: false, fehler: "persist_error" });
  await orchestrator.runProvisioningDrainExclusive();

  assert.deepEqual(await auftraegeIn(db), []);
  assert.deepEqual(anfragen, []);
});

for (const [fall, kundeVerschwindet, erwarteteAnfragen] of [
  ["verschwindet der Kunde nach dem Einreihen, wird beim Anbieter nichts bestellt", true, []],
  ["ist der Kunde da, wird die Nummer bestellt (Gegenprobe)", false, ["suche", "bestellung"]],
]) {
  test(`Eingereihter Nummernkauf: ${fall}`, async (t) => {
    fehlerMitlesen(t);
    const { store, db, kundeEntfernen } = await bestand();
    const { orchestrator, anfragen } = nummernkaufMit(store);
    assert.equal((await orchestrator.queueProvisioning(NUMMER, KUNDE)).ok, true);
    if (kundeVerschwindet) await kundeEntfernen();

    await orchestrator.runProvisioningDrainExclusive();

    assert.deepEqual(anfragen, erwarteteAnfragen);
    assert.equal((await nummernIn(db))[0].status, kundeVerschwindet ? "provisioning" : "active");
  });
}

test("Offene Auftraege anderer Instanzen: der Auftrag eines Kunden, der in der Datenbank fehlt, wird nicht zur Uebernahme angeboten", async () => {
  const { store, kundeEntfernen } = await bestand({ provisioningJobs: [AUFTRAG] });
  const { nummernkauf } = speicherBereiche(store);
  const offene = async () => {
    const { kandidaten } = await nummernkauf.ladeFremdeOffeneAuftraege("andere-instanz");
    return kandidaten.map(({ job }) => job.id);
  };
  assert.deepEqual(await offene(), [AUFTRAG.id], "Ausgangslage: mit Kunde ist der Auftrag dabei");

  await kundeEntfernen();

  assert.deepEqual(await offene(), []);
});

test("Fehlt der Kunde in der Datenbank, wird fuer seine Nummer kein Ersatz angelegt", async () => {
  const { store, db, kundeEntfernen } = await bestand({ status: "active" });
  await kundeEntfernen();

  await assert.rejects(
    speicherBereiche(store).nummern.ersatzAnfordern({ tenantId: KUNDE, oldNumberId: NUMMER, maxNumbers: 10, lauf: "lauf_1" }),
    new RegExp(KUNDE),
  );

  assert.deepEqual((await nummernIn(db)).map(({ id }) => id), [NUMMER]);
  assert.deepEqual(await auftraegeIn(db), []);
});

test("Fehlt der Kunde in der Datenbank, bricht der Abo-Abgleich mit einem Fehler ab, statt das Abo als erledigt zu melden", async () => {
  const { store, kundeEntfernen } = await bestand();
  await kundeEntfernen();
  const abfragen = [];

  await assert.rejects(
    aboAbgleichen({
      tenant: KUNDE,
      deps: { store, config: ABGLEICH_KONFIG, billing: { listCustomerSubscriptions: async (kunde) => abfragen.push(kunde) && [] } },
    }),
    new RegExp(KUNDE),
  );

  assert.deepEqual(abfragen, []);
});
