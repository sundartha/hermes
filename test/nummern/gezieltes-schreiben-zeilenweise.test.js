import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store.js";
import { POOL_GRENZEN } from "../../src/utils/pg-pool.ts";
import { legeMandantAn, makePgStore, makePgTestStore, warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const ANGELEGT_AM = "2026-11-30T10:00:00.000Z";
const FRIST_MELDUNG = "[pg] gezieltes Schreiben der Nummern: Frist abgelaufen";
const ALT = "alt-host:00000000-0000-4000-8000-0000000000a1";
const NEU = "neu-host:00000000-0000-4000-8000-0000000000b2";
const PLATTFORM_GRENZE = 20;
const MONATSPREIS_CENT = 500;
const VERSUCHE = 3;

const { store, db } = await makePgTestStore();

const nummer = (tenantId, id, mehr = {}) => ({
  id,
  tenantId,
  provider: "telnyx",
  status: "requested",
  country: "US",
  ...mehr,
});

const auftrag = (tenantId, id, numberId) => ({
  id,
  tenantId,
  numberId,
  kind: "provision_number",
  status: "queued",
  idempotencyKey: id,
  createdAt: ANGELEGT_AM,
  attempts: 0,
});

async function mandant(tenantId) {
  await legeMandantAn(store, tenantId);
  assert.equal(await store.ensureTenant(tenantId), true);
}

const imSpeicher = (liste, id) => store.load()[liste].find((zeile) => zeile.id === id);

const nummernIn = async (tenantId) =>
  (
    await db.query(
      "SELECT id, status, provider_number_id, provider_agent_phone_number_id AS agent, monthly_cost_cents AS preis FROM number WHERE tenant_id = $1 ORDER BY id",
      [tenantId],
    )
  ).rows;

const auftraegeIn = async (tenantId) =>
  (
    await db.query(
      "SELECT id, status, attempts, last_error FROM provisioning_job WHERE tenant_id = $1 ORDER BY id",
      [tenantId],
    )
  ).rows;

const kurz = (zeilen) => zeilen.map(({ id, status }) => [id, status]);

const mandantInDatenbank = async (tenantId) =>
  (await db.query("SELECT id FROM tenant WHERE id = $1", [tenantId])).rows.length;

async function sperren(name, id, { tabelle = "number", ereignis = "INSERT" } = {}) {
  await db.exec(`
    CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION '${name}'; END $$;
    CREATE TRIGGER ${name} BEFORE ${ereignis} ON ${tabelle}
      FOR EACH ROW WHEN (NEW.id = '${id}') EXECUTE FUNCTION ${name}();`);
  return () => db.exec(`DROP TRIGGER ${name} ON ${tabelle};`);
}

test("K4: abgelehnte neue Zeilen verhindern das Schreiben der uebrigen nicht, der erste Fehler wird gemeldet und Geschriebenes nicht erneut geschrieben", async () => {
  const tenantId = "t_k4_neu";
  await mandant(tenantId);
  const zustand = store.load();
  zustand.numbers.push(...["num_k4_a", "num_k4_b", "num_k4_c"].map((id) => nummer(tenantId, id)));
  zustand.provisioningJobs.push(
    auftrag(tenantId, "job_k4_a", "num_k4_a"),
    auftrag(tenantId, "job_k4_b", "num_k4_b"),
  );
  const ersteLoesen = await sperren("erste_gesperrt", "num_k4_a");
  const zweiteLoesen = await sperren("zweite_gesperrt", "num_k4_c");

  await assert.rejects(store.nummernSichern(tenantId), { message: "erste_gesperrt" });

  assert.deepEqual(kurz(await nummernIn(tenantId)), [["num_k4_b", "requested"]]);
  assert.deepEqual(kurz(await auftraegeIn(tenantId)), [["job_k4_b", "queued"]]);

  await ersteLoesen();
  await zweiteLoesen();
  await db.query("UPDATE number SET status = 'active' WHERE id = 'num_k4_b'");
  await db.query("UPDATE provisioning_job SET status = 'done' WHERE id = 'job_k4_b'");
  await store.nummernSichern(tenantId);

  assert.deepEqual(kurz(await nummernIn(tenantId)), [
    ["num_k4_a", "requested"],
    ["num_k4_b", "active"],
    ["num_k4_c", "requested"],
  ]);
  assert.deepEqual(kurz(await auftraegeIn(tenantId)), [
    ["job_k4_a", "queued"],
    ["job_k4_b", "done"],
  ]);
});

async function geschriebeneNummerMitAuftrag(tenantId, numberId, jobId) {
  await mandant(tenantId);
  const zustand = store.load();
  zustand.numbers.push(nummer(tenantId, numberId));
  zustand.provisioningJobs.push(auftrag(tenantId, jobId, numberId));
  await store.nummernSichern(tenantId);
}

test("K4: eine abgelehnte Aenderung an einer Nummer haelt die Aenderung am Auftrag nicht auf und bleibt offen", async () => {
  const tenantId = "t_k4_aendern";
  await geschriebeneNummerMitAuftrag(tenantId, "num_k4_d", "job_k4_d");
  imSpeicher("numbers", "num_k4_d").status = "provisioning";
  imSpeicher("provisioningJobs", "job_k4_d").status = "done";
  const loesen = await sperren("aenderung_gesperrt", "num_k4_d", { ereignis: "UPDATE" });

  await assert.rejects(store.nummernSichern(tenantId), { message: "aenderung_gesperrt" });

  assert.deepEqual(kurz(await nummernIn(tenantId)), [["num_k4_d", "requested"]]);
  assert.deepEqual(kurz(await auftraegeIn(tenantId)), [["job_k4_d", "done"]]);

  await loesen();
  await store.nummernSichern(tenantId);
  assert.deepEqual(kurz(await nummernIn(tenantId)), [["num_k4_d", "provisioning"]]);
});

test("K4: ein abgelehnter Auftrag haelt die Nummer nicht auf", async () => {
  const tenantId = "t_k4_auftrag";
  await mandant(tenantId);
  const zustand = store.load();
  zustand.numbers.push(nummer(tenantId, "num_k4_e"));
  zustand.provisioningJobs.push(auftrag(tenantId, "job_k4_e", "num_k4_e"));
  const loesen = await sperren("auftrag_gesperrt", "job_k4_e", { tabelle: "provisioning_job" });

  await assert.rejects(store.nummernSichern(tenantId), { message: "auftrag_gesperrt" });

  assert.deepEqual(kurz(await nummernIn(tenantId)), [["num_k4_e", "requested"]]);
  assert.deepEqual(await auftraegeIn(tenantId), []);
  await loesen();
});

test("K4: bei einem neuen Mandanten stehen Mandant und uebrige Nummer trotz einer abgelehnten Nummer", async () => {
  const tenantId = "t_k4_mandant";
  const zustand = store.load();
  zustand.tenants.push({ id: tenantId, status: "active" });
  zustand.numbers.push(nummer(tenantId, "num_k4_f"), nummer(tenantId, "num_k4_g"));
  const loesen = await sperren("teil_gesperrt", "num_k4_f");

  await assert.rejects(store.nummernSichern(tenantId), { message: "teil_gesperrt" });

  assert.equal(await mandantInDatenbank(tenantId), 1);
  assert.deepEqual(kurz(await nummernIn(tenantId)), [["num_k4_g", "requested"]]);
  await loesen();
});

test("K4: wird jede Zeile abgelehnt, steht auch der neue Mandant nicht in der Datenbank", async () => {
  const tenantId = "t_k4_alles";
  const zustand = store.load();
  zustand.tenants.push({ id: tenantId, status: "active" });
  zustand.numbers.push(nummer(tenantId, "num_k4_h"));
  const loesen = await sperren("alles_gesperrt", "num_k4_h");

  await assert.rejects(store.nummernSichern(tenantId), { message: "alles_gesperrt" });

  assert.equal(await mandantInDatenbank(tenantId), 0);
  assert.deepEqual(await nummernIn(tenantId), []);

  await loesen();
  await store.nummernSichern(tenantId);
  assert.equal(await mandantInDatenbank(tenantId), 1);
  assert.deepEqual(kurz(await nummernIn(tenantId)), [["num_k4_h", "requested"]]);
});

test("K7: Nachladen laesst eine ungeschriebene eigene Aenderung stehen, uebernimmt den Rest und schreibt danach nur die eigene Aenderung", async () => {
  const tenantId = "t_k7_nachladen";
  const e164 = "+12025550171";
  await mandant(tenantId);
  store
    .load()
    .numbers.push(nummer(tenantId, "num_k7_a", { e164, monthlyCostCents: MONATSPREIS_CENT }));
  await store.nummernSichern(tenantId);
  const eigene = imSpeicher("numbers", "num_k7_a");
  eigene.providerAgentPhoneNumberId = "phnum_eigen";
  await db.query(
    "UPDATE number SET status = 'active', provider_number_id = 'pnum_fremd', monthly_cost_cents = NULL WHERE id = 'num_k7_a'",
  );

  assert.equal(await store.nummerNachladen(e164), true);

  assert.equal(imSpeicher("numbers", "num_k7_a"), eigene);
  assert.deepEqual(
    [
      eigene.providerAgentPhoneNumberId,
      eigene.status,
      eigene.providerNumberId,
      eigene.monthlyCostCents,
    ],
    ["phnum_eigen", "active", "pnum_fremd", null],
  );

  await db.query("UPDATE number SET status = 'suspended' WHERE id = 'num_k7_a'");
  await store.nummernSichern(tenantId);
  assert.deepEqual(await nummernIn(tenantId), [
    {
      id: "num_k7_a",
      status: "suspended",
      provider_number_id: "pnum_fremd",
      agent: "phnum_eigen",
      preis: null,
    },
  ]);
});

test("K7: eine noch nie geschriebene eigene Nummer behaelt beim Nachladen ihre Werte und wird danach geschrieben", async () => {
  const tenantId = "t_k7_ungeschrieben";
  const e164 = "+12025550172";
  await mandant(tenantId);
  await db.query(
    "INSERT INTO number (id, tenant_id, e164, provider, status, country) VALUES ('num_k7_f', $1, $2, 'telnyx', 'requested', 'US')",
    [tenantId, e164],
  );
  store.load().numbers.push(nummer(tenantId, "num_k7_f", { e164, status: "provisioning" }));

  assert.equal(await store.nummerNachladen(e164), true);
  assert.equal(imSpeicher("numbers", "num_k7_f").status, "provisioning");

  await store.nummernSichern(tenantId);
  assert.deepEqual(kurz(await nummernIn(tenantId)), [["num_k7_f", "provisioning"]]);
});

test("K7: die Uebernahme eines Auftrags laesst ungeschriebene eigene Aenderungen an Nummer und Auftrag stehen", async () => {
  const tenantId = "t_k7_uebernahme";
  await geschriebeneNummerMitAuftrag(tenantId, "num_k7_b", "job_k7_b");
  imSpeicher("numbers", "num_k7_b").providerNumberId = "pnum_eigen";
  imSpeicher("provisioningJobs", "job_k7_b").attempts = VERSUCHE;
  await db.query("UPDATE number SET status = 'provisioning' WHERE id = 'num_k7_b'");
  await db.query(
    "UPDATE provisioning_job SET last_error = 'fremd', instanz = $1 WHERE id = 'job_k7_b'",
    [ALT],
  );

  const { nummernkauf } = speicherBereiche(store);
  assert.equal(
    await nummernkauf.uebernimmAuftrag({ tenantId, jobId: "job_k7_b", alt: ALT, neu: NEU }),
    true,
  );

  const eigeneNummer = imSpeicher("numbers", "num_k7_b");
  const eigenerAuftrag = imSpeicher("provisioningJobs", "job_k7_b");
  assert.deepEqual(
    [eigeneNummer.providerNumberId, eigeneNummer.status],
    ["pnum_eigen", "provisioning"],
  );
  assert.deepEqual([eigenerAuftrag.attempts, eigenerAuftrag.lastError], [VERSUCHE, "fremd"]);

  await db.query("UPDATE number SET status = 'active' WHERE id = 'num_k7_b'");
  await db.query("UPDATE provisioning_job SET last_error = 'spaeter' WHERE id = 'job_k7_b'");
  await store.nummernSichern(tenantId);
  const [geschrieben] = await nummernIn(tenantId);
  assert.deepEqual([geschrieben.provider_number_id, geschrieben.status], ["pnum_eigen", "active"]);
  assert.deepEqual(await auftraegeIn(tenantId), [
    { id: "job_k7_b", status: "queued", attempts: VERSUCHE, last_error: "spaeter" },
  ]);
});

async function nummerKaufen(tenantId, numberId, hoechstens) {
  await mandant(tenantId);
  const number = nummer(tenantId, numberId);
  store.load().numbers.push(number);
  const { nummernkauf } = speicherBereiche(store);
  return nummernkauf.legeNummerAn({
    tenantId,
    number,
    hoechstens,
    plattformHoechstens: PLATTFORM_GRENZE,
  });
}

test("K7: eine in der Datenbank angelegte Nummer gilt als gelesen und wird nicht im Ganzen ueberschrieben", async () => {
  const tenantId = "t_k7_angelegt";
  assert.deepEqual(await nummerKaufen(tenantId, "num_k7_c", 1), { ok: true });
  await db.query("UPDATE number SET status = 'active' WHERE id = 'num_k7_c'");

  await store.nummernSichern(tenantId);

  assert.deepEqual(kurz(await nummernIn(tenantId)), [["num_k7_c", "active"]]);
});

test("K7: eine abgelehnte Anlage gilt nicht als gelesen, das Speichern legt die Nummer an", async () => {
  const tenantId = "t_k7_abgelehnt";
  assert.deepEqual(await nummerKaufen(tenantId, "num_k7_d", 0), { ok: false });
  assert.deepEqual(await nummernIn(tenantId), []);

  await store.nummernSichern(tenantId);

  assert.deepEqual(kurz(await nummernIn(tenantId)), [["num_k7_d", "requested"]]);
});

test("K7: ohne Datenbankweg legt der Nummernkauf nichts in der Datenbank an", async () => {
  for (const speicherOhneWeg of [{}, { nummernSql: () => null }]) {
    const { nummernkauf } = speicherBereiche(speicherOhneWeg);
    const eingabe = { tenantId: "t_ohne", number: nummer("t_ohne", "num_ohne") };
    assert.equal(await nummernkauf.legeNummerAn(eingabe), null);
  }
});

test("K7: ein in der Datenbank angelegter Auftrag gilt als gelesen und setzt den Stand einer anderen Instanz nicht zurueck", async () => {
  const tenantId = "t_k7_auftrag";
  await mandant(tenantId);
  const number = nummer(tenantId, "num_k7_e");
  const zustand = store.load();
  zustand.numbers.push(number);
  const { nummernkauf } = speicherBereiche(store);
  const angelegt = await nummernkauf.legeAuftragAn({
    tenantId,
    numberId: number.id,
    idempotencyKey: "provision_num_k7_e",
    number,
    jetztIso: ANGELEGT_AM,
  });
  assert.equal(angelegt.id, "job_num_k7_e");
  zustand.provisioningJobs.push(angelegt);
  await db.query("UPDATE provisioning_job SET status = 'done' WHERE id = 'job_num_k7_e'");

  await store.nummernSichern(tenantId);

  assert.deepEqual(kurz(await auftraegeIn(tenantId)), [["job_num_k7_e", "done"]]);
});

test("K3: ohne verwerfbare Verbindung bricht das Schreiben nach der Frist trotzdem ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  const tenantId = "t_k3_gehalten";
  await legeMandantAn(store, tenantId);
  let haengt = false;
  const aenderungen = new EventEmitter();
  const andere = makePgStore({
    withClient: (fn) =>
      fn({
        query: (text, params) => {
          if (!text.startsWith("INSERT INTO number")) return db.query(text, params);
          haengt = true;
          aenderungen.emit("aenderung");
          return new Promise(() => {});
        },
        exec: (sql) => db.exec(sql),
      }),
  });
  await andere.init();
  andere.load().numbers.push(nummer(tenantId, "num_k3_gehalten"));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let stand = "offen";
  andere.nummernSichern(tenantId).then(
    () => {
      stand = "geschrieben";
      aenderungen.emit("aenderung");
    },
    (fehler) => {
      stand = fehler.message;
      aenderungen.emit("aenderung");
    },
  );
  await warteBis(t, { quellen: [aenderungen] }, () => haengt || stand !== "offen");

  t.mock.timers.tick(POOL_GRENZEN.flushStatementTimeoutMs);
  await warteBis(t, { quellen: [aenderungen] }, () => stand !== "offen");

  assert.equal(stand, FRIST_MELDUNG);
  await db.exec("ROLLBACK");
});
