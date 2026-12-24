import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";

const ANGELEGT_AM = "2026-12-02T10:00:00.000Z";

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "" });
const store = await import("../../src/store.js");
const { BOOTSTRAP_TENANT_ID } = await import("../../src/begriffe/mandant.ts");

let zaehler = 0;

afterEach(() => {
  const zustand = store.load();
  zustand.numbers = zustand.numbers.filter(({ tenantId }) => !tenantId.startsWith("t_boot_direkt_"));
  zustand.tenants = zustand.tenants.filter(({ id }) => !id.startsWith("t_boot_direkt_"));
});

function naechsterMandant() {
  zaehler += 1;
  return { tenantId: `t_boot_direkt_${zaehler}`, e164: `+1202557${String(zaehler).padStart(4, "0")}` };
}

async function mitFlushHindernis(arbeit) {
  const fremd = {
    id: "job_fremd_boot",
    tenantId: BOOTSTRAP_TENANT_ID,
    numberId: "num_gibt_es_nicht",
    kind: "provision_number",
    status: "queued",
    idempotencyKey: "job_fremd_boot",
    createdAt: ANGELEGT_AM,
    attempts: 0,
  };
  store.load().provisioningJobs.push(fremd);
  await arbeit();
  await store.drainFlushes().catch(() => {});
  store.load().provisioningJobs.splice(store.load().provisioningJobs.indexOf(fremd), 1);
}

const inDatenbank = (tenantId) =>
  laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    const mandanten = await transaktion.query("SELECT id, status FROM tenant WHERE id = $1", [tenantId]);
    const nummern = await transaktion.query("SELECT e164, status, provider FROM number WHERE tenant_id = $1", [tenantId]);
    return { mandanten: mandanten.rows, nummern: nummern.rows };
  });

test("K13: scheitert der Gesamt-Flush an einer fremden Tabelle, stehen Mandant und Nummer der Boot-Anlage trotzdem in der Datenbank", async () => {
  const { tenantId, e164 } = naechsterMandant();

  await mitFlushHindernis(() => store.bootstrapTenant(e164, tenantId, "telnyx"));

  assert.deepEqual(await inDatenbank(tenantId), {
    mandanten: [{ id: tenantId, status: "active" }],
    nummern: [{ e164, status: "active", provider: "telnyx" }],
  });
});

test("K13: scheitert der Gesamt-Flush an einer fremden Tabelle, steht die eingetragene Eigentuemer-Nummer trotzdem in der Datenbank", async () => {
  const { tenantId, e164 } = naechsterMandant();
  await laufendesHermes().db.query("INSERT INTO tenant (id, status, kyc_level, owner_name) VALUES ($1, 'active', 'card', 'Boot Tester')", [tenantId]);
  assert.equal(await store.ensureTenant(tenantId), true);

  await mitFlushHindernis(() => store.seedBootstrapNumber(e164, tenantId, "telnyx"));

  assert.deepEqual((await inDatenbank(tenantId)).nummern, [{ e164, status: "active", provider: "telnyx" }]);
});

test("K13: ist die Boot-Anlage nicht geschrieben, wirft sie statt Erfolg zu melden", async () => {
  const { tenantId, e164 } = naechsterMandant();
  await laufendesHermes().db.exec(`
    CREATE FUNCTION test_boot_gesperrt() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
    CREATE TRIGGER test_boot_gesperrt BEFORE INSERT ON number
      FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}') EXECUTE FUNCTION test_boot_gesperrt();`);

  await assert.rejects(store.bootstrapTenant(e164, tenantId, "telnyx"), { message: "Testaufbau: gesperrt" });
  await laufendesHermes().db.exec("DROP TRIGGER test_boot_gesperrt ON number;");

  assert.deepEqual((await inDatenbank(tenantId)).nummern, []);
});
