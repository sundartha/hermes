import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "tenant_zeile";
const INSTANZ_ALT = "alt-host:00000000-0000-4000-8000-0000000000e5";
const INSTANZ_NEU = "neu-host:00000000-0000-4000-8000-0000000000f6";
const ANGELEGT_AM = "2026-11-30T10:00:00.000Z";
const RUFNUMMER = "+12025550142";

const nummer = (id, tenantId = MANDANT) => ({
  id,
  tenantId,
  e164: null,
  provider: "telnyx",
  status: "requested",
  country: "US",
  providerNumberId: null,
  paymentIntentId: null,
});

const auftrag = (id, numberId) => ({
  id,
  tenantId: MANDANT,
  numberId,
  kind: "provision_number",
  status: "queued",
  idempotencyKey: id,
  createdAt: ANGELEGT_AM,
  attempts: 0,
});

async function aufbau() {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  await store.ensureTenant(MANDANT);
  const zeilen = async (sql) => (await db.query(sql)).rows;
  const nummern = () => zeilen("SELECT id, status, provider_agent_phone_number_id AS agent FROM number ORDER BY id");
  const auftraege = () => zeilen("SELECT id, status, attempts, last_error AS fehler FROM provisioning_job ORDER BY id");
  return { store, db, zeilen, nummern, auftraege };
}

const nummerVon = (store, id) => store.load().numbers.find((eintrag) => eintrag.id === id);
const auftragVon = (store, id) => store.load().provisioningJobs.find((eintrag) => eintrag.id === id);

async function sperren(db, { tabelle, vorgang, kennung }) {
  const name = `test_sperre_${kennung}`;
  await db.exec(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: ${kennung} gesperrt'; END $$;
    CREATE TRIGGER ${name} BEFORE ${vorgang} ON ${tabelle} FOR EACH ROW WHEN (NEW.id = '${kennung}') EXECUTE FUNCTION ${name}();`);
  return () => db.exec(`DROP TRIGGER ${name} ON ${tabelle};`);
}

async function mitGeschriebenemAuftrag() {
  const umgebung = await aufbau();
  const { store } = umgebung;
  store.load().numbers.push(nummer("num_a"));
  store.load().provisioningJobs.push(auftrag("job_a", "num_a"));
  await store.nummernSichern(MANDANT);
  return umgebung;
}

test("K4: abgelehnte neue Zeilen verhindern das Schreiben der uebrigen nicht, der erste Fehler wird gemeldet und Geschriebenes nicht erneut geschrieben", async () => {
  const { store, db, nummern, auftraege } = await aufbau();
  store.load().numbers.push(nummer("num_a"), nummer("num_b"), nummer("num_c"));
  store.load().provisioningJobs.push(auftrag("job_a", "num_a"), auftrag("job_b", "num_b"));
  const ersteEntsperren = await sperren(db, { tabelle: "number", vorgang: "INSERT", kennung: "num_a" });
  const zweiteEntsperren = await sperren(db, { tabelle: "number", vorgang: "INSERT", kennung: "num_c" });

  await assert.rejects(store.nummernSichern(MANDANT), /num_a gesperrt/);
  assert.deepEqual(await nummern(), [{ id: "num_b", status: "requested", agent: null }]);
  assert.deepEqual(await auftraege(), [{ id: "job_b", status: "queued", attempts: 0, fehler: null }]);

  await db.exec("UPDATE number SET status = 'active'; UPDATE provisioning_job SET status = 'done';");
  await ersteEntsperren();
  await zweiteEntsperren();
  await store.nummernSichern(MANDANT);

  assert.deepEqual(
    (await nummern()).map(({ id, status }) => [id, status]),
    [["num_a", "requested"], ["num_b", "active"], ["num_c", "requested"]],
  );
  assert.deepEqual(
    (await auftraege()).map(({ id, status }) => [id, status]),
    [["job_a", "queued"], ["job_b", "done"]],
  );
  await assert.doesNotReject(store.nummernSichern(MANDANT));
});

test("K4: eine abgelehnte Aenderung an einer Nummer haelt die Aenderung am Auftrag nicht auf und bleibt offen", async () => {
  const { store, db, nummern, auftraege } = await mitGeschriebenemAuftrag();
  const entsperren = await sperren(db, { tabelle: "number", vorgang: "UPDATE", kennung: "num_a" });
  nummerVon(store, "num_a").status = "provisioning";
  auftragVon(store, "job_a").attempts = 1;

  await assert.rejects(store.nummernSichern(MANDANT), /num_a gesperrt/);
  assert.deepEqual(await nummern(), [{ id: "num_a", status: "requested", agent: null }]);
  assert.deepEqual(await auftraege(), [{ id: "job_a", status: "queued", attempts: 1, fehler: null }]);

  await entsperren();
  await store.nummernSichern(MANDANT);
  assert.deepEqual(await nummern(), [{ id: "num_a", status: "provisioning", agent: null }]);
});

test("K4: bei einem neuen Mandanten stehen Mandant und uebrige Nummer trotz einer abgelehnten Nummer", async () => {
  const { store, db, zeilen } = await aufbau();
  const neu = "tenant_zeile_neu";
  store.load().tenants.push({ id: neu, status: "active" });
  store.load().numbers.push(nummer("num_gut", neu), nummer("num_schlecht", neu));
  await sperren(db, { tabelle: "number", vorgang: "INSERT", kennung: "num_schlecht" });

  await assert.rejects(store.nummernSichern(neu), /num_schlecht gesperrt/);

  assert.deepEqual(await zeilen("SELECT id FROM tenant WHERE id = 'tenant_zeile_neu'"), [{ id: neu }]);
  assert.deepEqual(await zeilen("SELECT id FROM number"), [{ id: "num_gut" }]);
});

test("K4: wird jede Zeile abgelehnt, steht auch der neue Mandant nicht in der Datenbank", async () => {
  const { store, db, zeilen } = await aufbau();
  const neu = "tenant_zeile_leer";
  store.load().tenants.push({ id: neu, status: "active" });
  store.load().numbers.push(nummer("num_allein", neu));
  await sperren(db, { tabelle: "number", vorgang: "INSERT", kennung: "num_allein" });

  await assert.rejects(store.nummernSichern(neu), /num_allein gesperrt/);

  assert.deepEqual(await zeilen("SELECT id FROM tenant WHERE id = 'tenant_zeile_leer'"), []);
});

test("K7: Nachladen laesst eine ungeschriebene eigene Aenderung stehen, uebernimmt den Rest und schreibt danach nur die eigene Aenderung", async () => {
  const { store, db, nummern } = await aufbau();
  store.load().numbers.push(nummer("num_a"));
  await store.nummernSichern(MANDANT);
  nummerVon(store, "num_a").providerAgentPhoneNumberId = "phnum_eigen";
  await db.query("UPDATE number SET status = 'active', e164 = $1", [RUFNUMMER]);

  assert.equal(await store.nummerNachladen(RUFNUMMER), true);
  const { status, e164, providerAgentPhoneNumberId } = nummerVon(store, "num_a");
  assert.deepEqual(
    { status, e164, providerAgentPhoneNumberId },
    { status: "active", e164: RUFNUMMER, providerAgentPhoneNumberId: "phnum_eigen" },
  );

  await db.query("UPDATE number SET status = 'released'");
  await store.nummernSichern(MANDANT);
  assert.deepEqual(await nummern(), [{ id: "num_a", status: "released", agent: "phnum_eigen" }]);
});

test("K7: die Uebernahme eines Auftrags laesst ungeschriebene eigene Aenderungen an Nummer und Auftrag stehen", async () => {
  const { store, db, nummern, auftraege } = await mitGeschriebenemAuftrag();
  await db.query("UPDATE provisioning_job SET instanz = $1, attempts = 3", [INSTANZ_ALT]);
  await db.query("UPDATE number SET status = 'provisioning'");
  nummerVon(store, "num_a").providerAgentPhoneNumberId = "phnum_eigen";
  auftragVon(store, "job_a").lastError = "eigener Fehler";

  const { nummernkauf } = speicherBereiche(store);
  const uebernahme = { tenantId: MANDANT, jobId: "job_a", alt: INSTANZ_ALT, neu: INSTANZ_NEU };
  assert.equal(await nummernkauf.uebernimmAuftrag(uebernahme), true);
  assert.equal(nummerVon(store, "num_a").status, "provisioning");
  assert.equal(nummerVon(store, "num_a").providerAgentPhoneNumberId, "phnum_eigen");
  assert.equal(auftragVon(store, "job_a").attempts, 3);
  assert.equal(auftragVon(store, "job_a").lastError, "eigener Fehler");

  await store.nummernSichern(MANDANT);
  assert.deepEqual(await nummern(), [{ id: "num_a", status: "provisioning", agent: "phnum_eigen" }]);
  assert.deepEqual(await auftraege(), [{ id: "job_a", status: "queued", attempts: 3, fehler: "eigener Fehler" }]);
});

const anlegen = (store, number, hoechstens) =>
  speicherBereiche(store).nummernkauf.legeNummerAn({ tenantId: MANDANT, number, hoechstens, plattformHoechstens: 5 });

test("K7: eine in der Datenbank angelegte Nummer gilt als gelesen und wird nicht im Ganzen ueberschrieben", async () => {
  const { store, db, nummern } = await aufbau();
  const neu = nummer("num_neu");
  assert.deepEqual(await anlegen(store, neu, 1), { ok: true });
  store.load().numbers.push(neu);
  await db.query("UPDATE number SET status = 'active'");
  neu.providerAgentPhoneNumberId = "phnum_neu";

  await store.nummernSichern(MANDANT);

  assert.deepEqual(await nummern(), [{ id: "num_neu", status: "active", agent: "phnum_neu" }]);
});

test("K7: eine abgelehnte Anlage gilt nicht als gelesen, das Speichern legt die Nummer an", async () => {
  const { store, nummern } = await aufbau();
  const abgelehnt = nummer("num_abgelehnt");
  assert.deepEqual(await anlegen(store, abgelehnt, 0), { ok: false });
  store.load().numbers.push(abgelehnt);

  await store.nummernSichern(MANDANT);

  assert.deepEqual(await nummern(), [{ id: "num_abgelehnt", status: "requested", agent: null }]);
});

test("K7: ohne Datenbankweg legt der Nummernkauf nichts in der Datenbank an", async () => {
  assert.equal(await speicherBereiche({}).nummernkauf.legeNummerAn({ tenantId: MANDANT }), null);
});

test("K7: ein in der Datenbank angelegter Auftrag gilt als gelesen und setzt den Stand einer anderen Instanz nicht zurueck", async () => {
  const { store, db, auftraege } = await aufbau();
  const neu = nummer("num_a");
  store.load().numbers.push(neu);
  const angelegt = await speicherBereiche(store).nummernkauf.legeAuftragAn({
    tenantId: MANDANT,
    numberId: neu.id,
    idempotencyKey: "schluessel_neu",
    number: neu,
    jetztIso: ANGELEGT_AM,
  });
  store.load().provisioningJobs.push(angelegt);
  await db.query("UPDATE provisioning_job SET status = 'done', attempts = 2");

  await store.nummernSichern(MANDANT);

  assert.deepEqual(await auftraege(), [{ id: "job_num_a", status: "done", attempts: 2, fehler: null }]);
});
