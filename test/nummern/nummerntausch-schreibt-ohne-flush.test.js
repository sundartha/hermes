import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";

const NUMMERN_OBERGRENZE = 100;
const alteNummer = (nr) => `+491579999${String(nr).padStart(4, "0")}`;
const MONATSPREIS = { currency: "USD", upfrontMicroCents: 100_000_000, monthlyMicroCents: 100_000_000 };
const ersatzNummer = (nr) => `+1202555${String(nr).padStart(4, "0")}`;
const ANGELEGT_AM = "2026-11-30T10:00:00.000Z";

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "" });
const { config } = await import("../../src/config.ts");
const store = await import("../../src/store.js");
const { legeNummernAn } = await import("../pg-helpers.js");
const { BOOTSTRAP_TENANT_ID } = await import("../../src/begriffe/mandant.ts");
const { runNummerntausch } = await import("../../src/nummern/eingang.ts");

Object.assign(config.provisioning, {
  provisioningEnabled: true,
  maxNumbers: NUMMERN_OBERGRENZE,
  maxNumbersPerTenant: 1,
});

let zaehler = 0;
let fehler = [];

afterEach(async () => {
  fehler = [];
  await nummernInDatenbankLoeschen(`t_tausch_direkt_${zaehler}`);
  const zustand = store.load();
  const betroffen = new Set(zustand.numbers.filter(({ tenantId }) => tenantId.startsWith("t_tausch_direkt_")).map(({ tenantId }) => tenantId));
  zustand.numbers = zustand.numbers.filter(({ tenantId }) => !betroffen.has(tenantId));
  zustand.provisioningJobs = zustand.provisioningJobs.filter(({ tenantId }) => !betroffen.has(tenantId));
});

async function mandantMitDeutscherNummer() {
  zaehler += 1;
  const tenantId = `t_tausch_direkt_${zaehler}`;
  store.load().tenants.push({ id: tenantId, status: "active", kycLevel: "card", ownerName: "Tausch Tester" });
  store.save();
  await store.drainFlushes();
  const nummer = { id: `num_alt_${zaehler}`, tenantId, e164: alteNummer(zaehler), provider: "telnyx", status: "active", providerNumberId: `pnum_alt_${zaehler}`, country: "DE" };
  await laufendesHermes().db.transaction((transaktion) => legeNummernAn(transaktion, { numbers: [nummer] }));
  return tenantId;
}

function anbieter() {
  const spur = { suchen: 0, bestellungen: 0, freigaben: [] };
  return {
    spur,
    async searchNumbers() {
      spur.suchen += 1;
      return [{ e164: ersatzNummer(zaehler), price: MONATSPREIS }];
    },
    async bestellungenZurReferenz() {
      return [];
    },
    async orderNumber({ e164 }) {
      spur.bestellungen += 1;
      return { e164, providerNumberId: "pnum_ersatz" };
    },
    async releaseNumber(kennung) {
      spur.freigaben.push(kennung);
    },
  };
}

const registrierer = {
  async ensureRegistration({ numberId }) {
    return { phoneNumberId: `phnum_${numberId}`, angelegt: true };
  },
};

async function tausche(gegenstelle, { mitFreigabe = false } = {}) {
  const zeilen = [];
  const logger = { log: (zeile) => zeilen.push(zeile), warn() {}, error: (zeile) => fehler.push(zeile) };
  await runNummerntausch({
    store,
    config,
    numberProvisioning: () => gegenstelle,
    sipRegistrar: registrierer,
    inboundTrunkSchreiber: null,
    audit: mitFreigabe ? { record: async () => {} } : undefined,
    logger,
  });
  return zeilen.filter((zeile) => zeile.startsWith("[nummerntausch]"));
}

const nummernInDatenbank = (tenantId) =>
  laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    const { rows } = await transaktion.query(
      "SELECT id, status, provider_agent_phone_number_id FROM number WHERE tenant_id = $1 ORDER BY id",
      [tenantId],
    );
    return rows;
  });

const nummernInDatenbankLoeschen = (tenantId) =>
  laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    await transaktion.query("DELETE FROM number WHERE tenant_id = $1", [tenantId]);
  });

const ersatzInDatenbank = async (tenantId) =>
  (await nummernInDatenbank(tenantId)).filter((zeile) => !zeile.id.startsWith("num_alt_"));

const aktiviereAufAnderemServer = (tenantId, { e164, providerNumberId }) =>
  laufendesHermes().db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    const { rows } = await transaktion.query(
      `UPDATE number SET status = 'active', e164 = $2, provider_number_id = $3
       WHERE tenant_id = $1 AND status = 'provisioning' RETURNING id`,
      [tenantId, e164, providerNumberId],
    );
    return rows;
  });

async function sperre(name, tenantId, bedingung) {
  await laufendesHermes().db.exec(`
    CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
    CREATE TRIGGER ${name} BEFORE INSERT OR UPDATE ON number
      FOR EACH ROW WHEN (NEW.tenant_id = '${tenantId}' AND ${bedingung}) EXECUTE FUNCTION ${name}();`);
  return () => laufendesHermes().db.exec(`DROP TRIGGER ${name} ON number;`);
}

test("K11: scheitert der Gesamt-Flush an einer fremden Tabelle, steht der Anspruch trotzdem geschrieben und der Ersatz wird gekauft", async () => {
  const tenantId = await mandantMitDeutscherNummer();
  const fremd = {
    id: "job_fremd_tausch",
    tenantId: BOOTSTRAP_TENANT_ID,
    numberId: "num_gibt_es_nicht",
    kind: "provision_number",
    status: "queued",
    idempotencyKey: "job_fremd_tausch",
    createdAt: ANGELEGT_AM,
    attempts: 0,
  };
  store.load().provisioningJobs.push(fremd);
  const gegenstelle = anbieter();

  const zeilen = await tausche(gegenstelle);
  store.load().provisioningJobs.splice(store.load().provisioningJobs.indexOf(fremd), 1);
  await store.drainFlushes().catch(() => {});

  assert.match(zeilen[0], /ergebnis=ersatz_aktiv$/);
  assert.equal(gegenstelle.spur.bestellungen, 1);
  const [ersatz] = await ersatzInDatenbank(tenantId);
  assert.equal(ersatz.status, "active");
  assert.equal(ersatz.provider_agent_phone_number_id, `phnum_${ersatz.id}`);
});

test("K11: ist der Anspruch nicht geschrieben, folgt kein Anbieteraufruf", async () => {
  const tenantId = await mandantMitDeutscherNummer();
  const aufheben = await sperre("test_anspruch_gesperrt", tenantId, "NEW.id NOT LIKE 'num_alt_%'");
  const gegenstelle = anbieter();

  const zeilen = await tausche(gegenstelle);
  await aufheben();

  assert.match(zeilen[0], /ergebnis=kauf_fehlgeschlagen$/);
  assert.deepEqual(gegenstelle.spur, { suchen: 0, bestellungen: 0, freigaben: [] });
  assert.deepEqual(await ersatzInDatenbank(tenantId), []);
});

test("Laesst sich der Monatspreis der Ersatznummer nicht schreiben, wird sie nicht bestellt, und die alte Nummer bleibt", async () => {
  const tenantId = await mandantMitDeutscherNummer();
  const aufheben = await sperre("test_preis_gesperrt", tenantId, "NEW.id NOT LIKE 'num_alt_%' AND NEW.monthly_cost_cents IS NOT NULL");
  const gegenstelle = anbieter();

  const zeilen = await tausche(gegenstelle, { mitFreigabe: true });
  await aufheben();

  assert.equal(gegenstelle.spur.bestellungen, 0, "ohne geschriebenen Preis wuerde fuer die Ersatznummer nach einem Absturz nie Miete gebucht");
  assert.deepEqual(gegenstelle.spur.freigaben, []);
  assert.match(zeilen[0], /ergebnis=kauf_fehlgeschlagen$/);
  assert.deepEqual((await ersatzInDatenbank(tenantId)).map(({ status }) => status), ["provisioning"]);
});

test("K12: ist der Ersatz nicht als aktiv geschrieben, bleibt die alte Nummer beim Anbieter", async () => {
  const tenantId = await mandantMitDeutscherNummer();
  const aufheben = await sperre("test_aktiv_gesperrt", tenantId, "NEW.id NOT LIKE 'num_alt_%' AND NEW.status = 'active'");
  const gegenstelle = anbieter();

  const zeilen = await tausche(gegenstelle, { mitFreigabe: true });
  await aufheben();

  assert.equal(gegenstelle.spur.bestellungen, 1);
  assert.match(zeilen[0], /ergebnis=kauf_fehlgeschlagen$/);
  assert.deepEqual(gegenstelle.spur.freigaben, []);
  assert.match(fehler.join("\n"), /\[nummerntausch\] .*number=num_\S+: Testaufbau: gesperrt/);
  const alt = (await nummernInDatenbank(tenantId)).find((zeile) => zeile.id.startsWith("num_alt_"));
  assert.equal(alt.status, "active");
});

test("K12: ist die Registrierung des Ersatzes nicht geschrieben, bleibt die alte Nummer beim Anbieter", async () => {
  const tenantId = await mandantMitDeutscherNummer();
  const aufheben = await sperre("test_registrierung_gesperrt", tenantId, "NEW.provider_agent_phone_number_id IS NOT NULL");
  const gegenstelle = anbieter();

  const zeilen = await tausche(gegenstelle, { mitFreigabe: true });
  await aufheben();

  assert.match(zeilen[0], /ergebnis=(registrierung|freigabe)_fehlgeschlagen$/);
  assert.deepEqual(gegenstelle.spur.freigaben, []);
});

test("K12: sind Ersatz und Registrierung geschrieben, wird die alte Nummer freigegeben", async () => {
  const tenantId = await mandantMitDeutscherNummer();
  const gegenstelle = anbieter();

  const zeilen = await tausche(gegenstelle, { mitFreigabe: true });

  assert.match(zeilen[0], /ergebnis=getauscht$/);
  assert.deepEqual(gegenstelle.spur.freigaben, [`pnum_alt_${zaehler}`]);
  const [ersatz] = await ersatzInDatenbank(tenantId);
  assert.deepEqual([ersatz.status, ersatz.provider_agent_phone_number_id], ["active", `phnum_${ersatz.id}`]);
});

test("Hat ein anderer Server die bestellte Ersatznummer schon aktiviert, schliesst der Tausch ab und gibt die alte Nummer frei", async () => {
  const tenantId = await mandantMitDeutscherNummer();
  const gegenstelle = anbieter();
  const bestellen = gegenstelle.orderNumber;
  let vomAnderenServerAktiviert = [];
  gegenstelle.orderNumber = async (auftrag) => {
    const bestellung = await bestellen(auftrag);
    vomAnderenServerAktiviert = await aktiviereAufAnderemServer(tenantId, bestellung);
    return bestellung;
  };

  const zeilen = await tausche(gegenstelle, { mitFreigabe: true });

  assert.equal(vomAnderenServerAktiviert.length, 1, "Aufbau: der andere Server hat genau den Ersatz aktiviert");
  assert.match(zeilen[0], /ergebnis=getauscht$/);
  assert.equal(gegenstelle.spur.bestellungen, 1);
  assert.deepEqual(gegenstelle.spur.freigaben, [`pnum_alt_${zaehler}`], "sonst zahlt der Kunde zwei Nummern");
  const ersatz = await ersatzInDatenbank(tenantId);
  assert.deepEqual(
    ersatz.map((zeile) => [zeile.id, zeile.status, zeile.provider_agent_phone_number_id]),
    vomAnderenServerAktiviert.map(({ id }) => [id, "active", `phnum_${id}`]),
  );
});
