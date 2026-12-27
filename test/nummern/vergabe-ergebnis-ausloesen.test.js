import assert from "node:assert/strict";
import { test } from "node:test";

import { makeProvisioningOrchestrator } from "../../src/nummern/eingang.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_vergabe";
const NUMMER = "num_vergabe";

const neueNummer = () => ({ id: NUMMER, tenantId: MANDANT, provider: "telnyx", status: "provisioning", country: "US" });
const vergibt = (zustand) => {
  const number = neueNummer();
  zustand.numbers.push(number);
  return { ok: true, wert: { number } };
};
const ablehnung = (grund) => () => ({ ok: false, fehler: grund });

async function ausloesen(vergabe, { provisioningEnabled = false } = {}) {
  const { store } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  const spur = { audit: [], eingereiht: [] };
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({ ...OHNE_EL_ZUGANG, paymentEnabled: false, provisioningEnabled, maxNumbersPerTenant: 1 }),
    queue: { enqueue: async (auftrag) => spur.eingereiht.push(auftrag), drain: async () => {} },
    billing: {},
    metering: {},
    numberProvisioning: () => ({}),
    handleProvisionJob: async () => ({}),
    resolveProvisionRetry: vergabe,
    audit: (aktion, _kennung, detail) => spur.audit.push([aktion, detail]),
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber: () => null,
  });
  spur.ergebnis = await orchestrator.triggerTenantProvisioning(MANDANT);
  await store.schreibvorgaengeAbwarten();
  spur.nummern = (await store.nummernbildVon(MANDANT)).numbers;
  return spur;
}

test("Lehnt die Vergabe einen Mandanten ohne Abo ab, wird nichts gespeichert und nichts gekauft", async () => {
  const spur = await ausloesen(ablehnung("tenant_inactive"));

  assert.deepEqual(spur.ergebnis, { ok: false, fehler: "tenant_inactive" });
  assert.deepEqual(spur.nummern, []);
  assert.deepEqual(spur.eingereiht, []);
});

test("Hat der Mandant schon eine Nummer, nennt die Antwort das ohne Pruefprotokoll-Zeile", async () => {
  const spur = await ausloesen(ablehnung("already_provisioned"));

  assert.deepEqual(spur.ergebnis, { ok: false, fehler: "already_provisioned" });
  assert.deepEqual(spur.audit, []);
});

test("Ein haengender Auftrag wird mit seiner Nummer erneut eingereiht", async () => {
  const job = { id: "job_vergabe", numberId: NUMMER, tenantId: MANDANT, idempotencyKey: `provision_${NUMMER}` };
  const wert = { reason: "redrive", numberId: NUMMER, jobId: job.id, job };

  const spur = await ausloesen(() => ({ ok: true, wert }), { provisioningEnabled: true });

  assert.deepEqual(spur.ergebnis, { ok: true, wert: { reason: "redrive", numberId: NUMMER, jobId: job.id } });
  assert.deepEqual(spur.eingereiht, [{ kind: "provision_number", payload: { numberId: NUMMER, tenantId: MANDANT }, idempotencyKey: job.idempotencyKey }]);
});

test("Eine neue Anfrage ohne Kauffreigabe speichert die Nummer und wird als Probelauf gemeldet", async () => {
  const spur = await ausloesen(vergibt);

  assert.deepEqual(spur.ergebnis, { ok: true, wert: { reason: "dry_run", numberId: NUMMER } });
  assert.deepEqual(spur.nummern.map((nummer) => nummer.id), [NUMMER]);
});
