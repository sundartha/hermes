import assert from "node:assert/strict";
import { test } from "node:test";
import { starteHermesImTestprozess } from "../abrechnung/server-mit-testdatenbank.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const alteNummer = (nr) => `+491579998${String(nr).padStart(4, "0")}`;
const ersatzNummer = (nr) => `+1202558${String(nr).padStart(4, "0")}`;

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "" });
const { config } = await import("../../src/config.ts");
const store = await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);
const { runNummerntausch } = await import("../../src/nummern/eingang.ts");
const { legeNummernAn } = await import("../pg-helpers.js");

Object.assign(config.provisioning, { provisioningEnabled: true, maxNumbersPerTenant: 1 });

let zaehler = 0;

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
  const eintraege = [];
  const getauscht = await runNummerntausch({
    store,
    config,
    numberProvisioning: () => gegenstelle,
    sipRegistrar: registrierer,
    inboundTrunkSchreiber: null,
    audit: { record: async (eintrag) => eintraege.push(eintrag) },
    logger: { log() {}, warn() {}, error() {} },
  });
  return { ergebnisse: getauscht.map(({ ergebnis }) => ergebnis), eintraege };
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

test("K13: nach dem Nummerntausch steht die freigegebene Nummer mit geleerter Registrierung in der Datenbank", async () => {
  const tenantId = await mandantMitDeutscherNummer();
  const gegenstelle = anbieter();

  const { ergebnisse } = await tausche(gegenstelle);
  await store.schreibvorgaengeAbwarten();

  assert.deepEqual(ergebnisse, ["getauscht"]);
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

  const { ergebnisse, eintraege } = await tausche(gegenstelle);

  assert.deepEqual(ergebnisse, ["freigabe_fehlgeschlagen"]);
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
