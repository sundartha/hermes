import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";

const ANGELEGT_AM = "2026-12-02T10:00:00.000Z";
const ZUGANG_FP = "fp_trunk_direkt";

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "" });
const store = await import("../../src/store.js");
const { BOOTSTRAP_TENANT_ID } = await import("../../src/begriffe/mandant.ts");

let zaehler = 0;

afterEach(() => {
  const zustand = store.load();
  zustand.numbers = zustand.numbers.filter(({ tenantId }) => !tenantId.startsWith("t_trunk_direkt_"));
  zustand.tenants = zustand.tenants.filter(({ id }) => !id.startsWith("t_trunk_direkt_"));
});

async function mandantMitNummer({ belegt = false } = {}) {
  zaehler += 1;
  const tenantId = `t_trunk_direkt_${zaehler}`;
  const zustand = store.load();
  zustand.tenants.push({ id: tenantId, status: "active", kycLevel: "card", ownerName: "Trunk Tester" });
  zustand.numbers.push({
    id: `num_trunk_${zaehler}`,
    tenantId,
    e164: `+1202556${String(zaehler).padStart(4, "0")}`,
    provider: "telnyx",
    status: "active",
    providerNumberId: `pnum_trunk_${zaehler}`,
    providerAgentPhoneNumberId: `phnum_trunk_${zaehler}`,
    country: "US",
    language: "en",
    paymentIntentId: null,
    ...(belegt ? { elInboundTrunkBelegtAt: ANGELEGT_AM, elInboundTrunkZugangFp: ZUGANG_FP } : {}),
  });
  await store.nummernSichern(tenantId);
  return { tenantId, numberId: `num_trunk_${zaehler}` };
}

async function mitFlushHindernis(arbeit) {
  const fremd = {
    id: "job_fremd_trunk",
    tenantId: BOOTSTRAP_TENANT_ID,
    numberId: "num_gibt_es_nicht",
    kind: "provision_number",
    status: "queued",
    idempotencyKey: "job_fremd_trunk",
    createdAt: ANGELEGT_AM,
    attempts: 0,
  };
  store.load().provisioningJobs.push(fremd);
  const ergebnis = await arbeit();
  await store.drainFlushes().catch(() => {});
  store.load().provisioningJobs.splice(store.load().provisioningJobs.indexOf(fremd), 1);
  return ergebnis;
}

const belegInDatenbank = (tenantId) =>
  laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    const { rows } = await transaktion.query(
      "SELECT el_inbound_trunk_belegt_at, el_inbound_trunk_zugang_fp FROM number WHERE tenant_id = $1",
      [tenantId],
    );
    return rows[0];
  });

test("K13: scheitert der Gesamt-Flush an einer fremden Tabelle, steht der gesetzte Trunk-Beleg trotzdem in der Datenbank", async () => {
  const { tenantId, numberId } = await mandantMitNummer();

  const ergebnis = await mitFlushHindernis(async () => {
    const gesetzt = store.markNumberElInboundTrunkBelegt(numberId, { nowIso: ANGELEGT_AM, zugangFp: ZUGANG_FP });
    await gesetzt.geschrieben;
    return gesetzt;
  });

  assert.equal(ergebnis.changed, true);
  const zeile = await belegInDatenbank(tenantId);
  assert.equal(new Date(zeile.el_inbound_trunk_belegt_at).toISOString(), ANGELEGT_AM);
  assert.equal(zeile.el_inbound_trunk_zugang_fp, ZUGANG_FP);
});

test("K13: scheitert der Gesamt-Flush an einer fremden Tabelle, ist der geleerte Trunk-Beleg trotzdem in der Datenbank geleert", async () => {
  const { tenantId, numberId } = await mandantMitNummer({ belegt: true });
  assert.equal(new Date((await belegInDatenbank(tenantId)).el_inbound_trunk_belegt_at).toISOString(), ANGELEGT_AM);

  await mitFlushHindernis(() => store.clearNumberElInboundTrunkBeleg(numberId).geschrieben);

  assert.deepEqual(await belegInDatenbank(tenantId), { el_inbound_trunk_belegt_at: null, el_inbound_trunk_zugang_fp: null });
});

test("K13: ist der Beleg nicht geschrieben, scheitert das Schreiben des Rueckgabewerts", async () => {
  const { tenantId, numberId } = await mandantMitNummer();
  await laufendesHermes().db.exec(`
    CREATE FUNCTION test_trunk_gesperrt() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
    CREATE TRIGGER test_trunk_gesperrt BEFORE UPDATE ON number
      FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}' AND NEW.el_inbound_trunk_belegt_at IS NOT NULL)
      EXECUTE FUNCTION test_trunk_gesperrt();`);

  const gesetzt = store.markNumberElInboundTrunkBelegt(numberId, { nowIso: ANGELEGT_AM, zugangFp: ZUGANG_FP });
  await assert.rejects(gesetzt.geschrieben, { message: "Testaufbau: gesperrt" });
  await laufendesHermes().db.exec("DROP TRIGGER test_trunk_gesperrt ON number;");

  assert.equal((await belegInDatenbank(tenantId)).el_inbound_trunk_belegt_at, null);
});

test("K13: ein unveraenderter Beleg wird nicht noch einmal geschrieben", async () => {
  const { numberId } = await mandantMitNummer({ belegt: true });

  const gesetzt = store.markNumberElInboundTrunkBelegt(numberId, { nowIso: ANGELEGT_AM, zugangFp: ZUGANG_FP });

  assert.equal(gesetzt.changed, false);
  assert.equal(gesetzt.geschrieben, undefined);
});
