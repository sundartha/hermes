import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";
import { fakeProvisioner, fakeSipRegistrar } from "../helpers.js";

const ANGELEGT_AM = "2026-12-02T10:00:00.000Z";

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "" });
const store = await import("../../src/store.js");
const { BOOTSTRAP_TENANT_ID } = await import("../../src/begriffe/mandant.ts");
const { releaseTenantNumbersOnErase } = await import("../../src/release-reconcile.ts");

let zaehler = 0;

afterEach(() => {
  const zustand = store.load();
  zustand.numbers = zustand.numbers.filter(({ tenantId }) => !tenantId.startsWith("t_freigabe_direkt_"));
  zustand.tenants = zustand.tenants.filter(({ id }) => !id.startsWith("t_freigabe_direkt_"));
});

async function mandantMitNummer() {
  zaehler += 1;
  const tenantId = `t_freigabe_direkt_${zaehler}`;
  const zustand = store.load();
  zustand.tenants.push({ id: tenantId, status: "active", kycLevel: "card", ownerName: "Freigabe Tester" });
  zustand.numbers.push({
    id: `num_frei_${zaehler}`,
    tenantId,
    e164: `+1202555${String(zaehler).padStart(4, "0")}`,
    provider: "telnyx",
    status: "active",
    providerNumberId: `pnum_frei_${zaehler}`,
    providerAgentPhoneNumberId: `phnum_frei_${zaehler}`,
    country: "US",
    language: "en",
    paymentIntentId: null,
  });
  await store.nummernSichern(tenantId);
  return tenantId;
}

async function gebe(tenantId) {
  const eintraege = [];
  const gegenstelle = fakeProvisioner();
  const freigaben = [];
  gegenstelle.releaseNumber = async (kennung) => {
    freigaben.push(kennung);
  };
  const ergebnis = await releaseTenantNumbersOnErase({
    store,
    provisioner: gegenstelle,
    audit: { record: async (eintrag) => eintraege.push(eintrag) },
    logger: { log() {}, warn() {} },
    sipRegistrar: fakeSipRegistrar(),
    tenantId,
  });
  return { ergebnis, eintraege, freigaben };
}

const nummerInDatenbank = (tenantId) =>
  laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    const { rows } = await transaktion.query(
      "SELECT status, provider_agent_phone_number_id FROM number WHERE tenant_id = $1",
      [tenantId],
    );
    return rows[0];
  });

async function sperre(name, tenantId, bedingung) {
  await laufendesHermes().db.exec(`
    CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
    CREATE TRIGGER ${name} BEFORE UPDATE ON number
      FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}' AND ${bedingung}) EXECUTE FUNCTION ${name}();`);
  return () => laufendesHermes().db.exec(`DROP TRIGGER ${name} ON number;`);
}

test("K13: scheitert der Gesamt-Flush an einer fremden Tabelle, steht die freigegebene Nummer mit geleerter Registrierung trotzdem in der Datenbank", async () => {
  const tenantId = await mandantMitNummer();
  const fremd = {
    id: "job_fremd_freigabe",
    tenantId: BOOTSTRAP_TENANT_ID,
    numberId: "num_gibt_es_nicht",
    kind: "provision_number",
    status: "queued",
    idempotencyKey: "job_fremd_freigabe",
    createdAt: ANGELEGT_AM,
    attempts: 0,
  };
  store.load().provisioningJobs.push(fremd);

  const { ergebnis, freigaben } = await gebe(tenantId);
  await store.drainFlushes().catch(() => {});
  store.load().provisioningJobs.splice(store.load().provisioningJobs.indexOf(fremd), 1);

  assert.deepEqual(ergebnis, { released: 1, aborted: 0 });
  assert.deepEqual(freigaben, [`pnum_frei_${zaehler}`]);
  assert.deepEqual(await nummerInDatenbank(tenantId), { status: "released", provider_agent_phone_number_id: null });
});

test("K14: scheitert das Schreiben nach der Loeschung beim Anbieter, steht ein Abbruch im Audit und die Wiederholung schreibt die Freigabe", async (t) => {
  const takt = await store.starteInstanzTakt();
  t.after(() => takt.abmelden());
  t.mock.method(console, "error", () => {});
  const tenantId = await mandantMitNummer();
  const aufheben = await sperre("test_freigabe_gesperrt", tenantId, "NEW.status = 'released'");

  const { ergebnis, eintraege, freigaben } = await gebe(tenantId);

  assert.deepEqual(ergebnis, { released: 0, aborted: 1 });
  assert.deepEqual(freigaben, [`pnum_frei_${zaehler}`]);
  assert.deepEqual(
    eintraege.map(({ action, detail }) => [action, detail]),
    [["did_release_aborted", `number=num_frei_${zaehler} grund=store_mutation_nach_delete`]],
  );
  assert.equal((await nummerInDatenbank(tenantId)).status, "active");

  await aufheben();
  await takt.nachschreiben();

  assert.deepEqual(await nummerInDatenbank(tenantId), { status: "released", provider_agent_phone_number_id: null });
});
