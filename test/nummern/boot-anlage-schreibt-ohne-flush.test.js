import assert from "node:assert/strict";
import { test } from "node:test";
import { starteHermesImTestprozess } from "../abrechnung/server-mit-testdatenbank.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";


const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "" });
const store = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);

let zaehler = 0;

function naechsterMandant() {
  zaehler += 1;
  return { tenantId: `t_boot_direkt_${zaehler}`, e164: `+1202557${String(zaehler).padStart(4, "0")}` };
}

const inDatenbank = (tenantId) =>
  laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    const mandanten = await transaktion.query("SELECT id, status FROM tenant WHERE id = $1", [tenantId]);
    const nummern = await transaktion.query("SELECT e164, status, provider FROM number WHERE tenant_id = $1", [tenantId]);
    return { mandanten: mandanten.rows, nummern: nummern.rows };
  });

test("K13: nach der Boot-Anlage stehen Mandant und Nummer in der Datenbank", async () => {
  const { tenantId, e164 } = naechsterMandant();

  await store.bootstrapTenant(e164, tenantId, "telnyx");

  assert.deepEqual(await inDatenbank(tenantId), {
    mandanten: [{ id: tenantId, status: "active" }],
    nummern: [{ e164, status: "active", provider: "telnyx" }],
  });
});

test("K13: die eingetragene Eigentuemer-Nummer steht in der Datenbank", async () => {
  const { tenantId, e164 } = naechsterMandant();
  await laufendesHermes().db.query("INSERT INTO tenant (id, status, kyc_level, owner_name) VALUES ($1, 'active', 'card', 'Boot Tester')", [tenantId]);
  assert.equal(await store.ensureTenant(tenantId), true);

  await store.seedBootstrapNumber(e164, tenantId, "telnyx");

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
