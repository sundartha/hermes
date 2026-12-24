import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";

const ANGELEGT_AM = "2026-12-02T10:00:00.000Z";
const alteNummer = (nr) => `+491579998${String(nr).padStart(4, "0")}`;
const ersatzNummer = (nr) => `+1202558${String(nr).padStart(4, "0")}`;

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "" });
const { config } = await import("../../src/config.ts");
const store = await import("../../src/store.js");
const { BOOTSTRAP_TENANT_ID } = await import("../../src/begriffe/mandant.ts");
const { runNummerntausch } = await import("../../src/nummern/eingang.ts");
const { legeNummernAn } = await import("../pg-helpers.js");

Object.assign(config.provisioning, { provisioningEnabled: true, maxNumbers: 100, maxNumbersPerTenant: 1 });

let zaehler = 0;

afterEach(() => {
  const zustand = store.load();
  zustand.numbers = zustand.numbers.filter(({ tenantId }) => !tenantId.startsWith("t_freigabe_direkt_"));
  zustand.provisioningJobs = zustand.provisioningJobs.filter(({ tenantId }) => !tenantId.startsWith("t_freigabe_direkt_"));
  zustand.tenants = zustand.tenants.filter(({ id }) => !id.startsWith("t_freigabe_direkt_"));
});

async function mandantMitDeutscherNummer() {
  zaehler += 1;
  const tenantId = `t_freigabe_direkt_${zaehler}`;
  await laufendesHermes().db.query("INSERT INTO tenant (id, status, kyc_level, owner_name) VALUES ($1, 'active', 'card', 'Freigabe Tester')", [tenantId]);
  assert.equal(await store.ensureTenant(tenantId), true);
  const nummer = {
    id: `num_alt_${zaehler}`,
    tenantId,
    e164: alteNummer(zaehler),
    provider: "telnyx",
    status: "active",
    providerNumberId: `pnum_alt_${zaehler}`,
    providerAgentPhoneNumberId: `phnum_alt_${zaehler}`,
    country: "DE",
    paymentIntentId: null,
  };
  await laufendesHermes().db.transaction((transaktion) => legeNummernAn(transaktion, { numbers: [nummer] }));
  return tenantId;
}

function anbieter() {
  const freigaben = [];
  return {
    freigaben,
    async searchNumbers() {
      return [{ e164: ersatzNummer(zaehler) }];
    },
    async bestellungenZurReferenz() {
      return [];
    },
    async orderNumber({ e164 }) {
      return { e164, providerNumberId: "pnum_ersatz" };
    },
    async releaseNumber(kennung) {
      freigaben.push(kennung);
    },
  };
}

const registrierer = {
  async ensureRegistration({ numberId }) {
    return { phoneNumberId: `phnum_${numberId}`, angelegt: true };
  },
  async removeRegistration() {
    return { accepted: true, status: 200 };
  },
};

async function tausche(gegenstelle) {
  const zeilen = [];
  const eintraege = [];
  await runNummerntausch({
    store,
    config,
    numberProvisioning: () => gegenstelle,
    sipRegistrar: registrierer,
    inboundTrunkSchreiber: null,
    audit: { record: async (eintrag) => eintraege.push(eintrag) },
    logger: { log: (zeile) => zeilen.push(zeile), warn() {}, error() {} },
  });
  return { ergebnis: zeilen.find((zeile) => zeile.startsWith("[nummerntausch]")), eintraege };
}

const alteNummerInDatenbank = (tenantId) =>
  laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    const { rows } = await transaktion.query(
      "SELECT status, provider_agent_phone_number_id FROM number WHERE tenant_id = $1 AND id LIKE 'num_alt_%'",
      [tenantId],
    );
    return rows[0];
  });

test("K13: scheitert der Gesamt-Flush an einer fremden Tabelle, steht die freigegebene Nummer mit geleerter Registrierung trotzdem in der Datenbank", async () => {
  const tenantId = await mandantMitDeutscherNummer();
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
  const gegenstelle = anbieter();

  const { ergebnis } = await tausche(gegenstelle);
  await store.drainFlushes().catch(() => {});
  store.load().provisioningJobs.splice(store.load().provisioningJobs.indexOf(fremd), 1);

  assert.match(ergebnis, /ergebnis=getauscht$/);
  assert.deepEqual(gegenstelle.freigaben, [`pnum_alt_${zaehler}`]);
  assert.deepEqual(await alteNummerInDatenbank(tenantId), { status: "released", provider_agent_phone_number_id: null });
});

test("K14: scheitert das Schreiben nach der Loeschung beim Anbieter, steht ein Abbruch im Audit und der naechste Lauf schreibt die Freigabe", async (t) => {
  t.mock.method(console, "error", () => {});
  const tenantId = await mandantMitDeutscherNummer();
  await laufendesHermes().db.exec(`
    CREATE FUNCTION test_freigabe_gesperrt() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
    CREATE TRIGGER test_freigabe_gesperrt BEFORE UPDATE ON number
      FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}' AND NEW.status = 'released') EXECUTE FUNCTION test_freigabe_gesperrt();`);
  const gegenstelle = anbieter();

  const { ergebnis, eintraege } = await tausche(gegenstelle);

  assert.match(ergebnis, /ergebnis=freigabe_fehlgeschlagen$/);
  assert.deepEqual(gegenstelle.freigaben, [`pnum_alt_${zaehler}`]);
  assert.deepEqual(
    eintraege.map(({ action, detail }) => [action, detail]),
    [["did_release_aborted", `number=num_alt_${zaehler} grund=store_mutation_nach_delete`]],
  );
  assert.equal((await alteNummerInDatenbank(tenantId)).status, "active");

  await laufendesHermes().db.exec("DROP TRIGGER test_freigabe_gesperrt ON number;");
  await tausche(anbieter());

  assert.deepEqual(await alteNummerInDatenbank(tenantId), { status: "released", provider_agent_phone_number_id: null });
});
