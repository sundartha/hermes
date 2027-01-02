import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { neueTestdatenbank } from "../testdatenbank.js";
import { config } from "../../src/config.ts";
import { KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { BOOTSTRAP_TENANT_ID, makePgStore } from "../pg-helpers.js";
import { mandantZuAnmeldungIn } from "../helpers/mandant-zu-anmeldung.js";
import { anmeldungMitSystemrolle, vererbeSelbst } from "./geerbte-systemrolle.js";
import { mitVerbindung } from "./postgres-datenbank.js";

const OWNER_SUB = "owner-sub-1";
const ANDERE_ANMELDUNG = "owner-sub-2";
const FREMDER_KUNDE = "t_fremd";
const ANMELDUNG_SCHREIBEN = /^\s*UPDATE tenant\b[\s\S]*\bidp_subject\b/;
const EINTRAEGE_MITZAEHLEN = `
  CREATE TABLE test_anmeldung_eintraege (wert text);
  CREATE FUNCTION test_anmeldung_merken() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN INSERT INTO test_anmeldung_eintraege VALUES (NEW.idp_subject); RETURN NEW; END $$;
  CREATE TRIGGER test_anmeldung_merken AFTER UPDATE OF idp_subject ON tenant FOR EACH ROW EXECUTE FUNCTION test_anmeldung_merken();`;

const runnerFor = (db, vorAbfrage = async () => {}) => ({
  withClient: (fn) =>
    fn({
      query: async (t, p) => {
        await vorAbfrage(t);
        return db.query(t, p);
      },
      exec: (sql) => db.exec(sql),
    }),
});

async function withOwnerIdpSubject(value, fn) {
  const saved = config.auth.ownerIdpSubject;
  config.auth.ownerIdpSubject = value;
  try {
    return await fn();
  } finally {
    config.auth.ownerIdpSubject = saved;
  }
}

async function starte(db, anmeldung, vorAbfrage) {
  return withOwnerIdpSubject(anmeldung, async () => {
    const store = makePgStore(runnerFor(db, vorAbfrage));
    await store.init();
    return store;
  });
}

async function dbIdpSubject(db) {
  const rows = (
    await db.query(`SELECT idp_subject FROM tenant WHERE id = $1`, [BOOTSTRAP_TENANT_ID])
  ).rows;
  return rows[0]?.idp_subject ?? null;
}

const eintraege = async (db) => (await db.query("SELECT wert FROM test_anmeldung_eintraege")).rows.map(({ wert }) => wert);

const db = await neueTestdatenbank();
await starte(db, "");
await db.exec(EINTRAEGE_MITZAEHLEN);

beforeEach(async () => {
  await db.query("UPDATE tenant SET idp_subject = NULL");
  await db.query("DELETE FROM test_anmeldung_eintraege");
});

test("Die Anmeldung aus OWNER_IDP_SUBJECT führt nach jedem Start zum Betreiber, Leerzeichen drumherum gehören nicht dazu", async () => {
  const store = await starte(db, `  ${OWNER_SUB}  `);
  assert.equal(await mandantZuAnmeldungIn(store)(OWNER_SUB), BOOTSTRAP_TENANT_ID, "aus der Datenbank aufloesbar");
  assert.equal(await dbIdpSubject(db), OWNER_SUB, "idp_subject in der DB persistiert");

  const reopened = await starte(db, OWNER_SUB);
  assert.equal(await mandantZuAnmeldungIn(reopened)(OWNER_SUB), BOOTSTRAP_TENANT_ID, "nach dem Neustart aufloesbar");
  assert.deepEqual(await eintraege(db), [OWNER_SUB], "der zweite Start traegt die Anmeldung nicht noch einmal ein");
});

test("Startet Hermes mit OWNER_IDP_SUBJECT, bekommt nur der Betreiber die Anmeldung und id_verified, ein fremder Kunde ohne beides bleibt ohne beides", async () => {
  await db.query("UPDATE tenant SET kyc_level = NULL, idp_subject = NULL WHERE id = $1", [BOOTSTRAP_TENANT_ID]);
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [FREMDER_KUNDE]);

  await starte(db, OWNER_SUB);

  const { rows } = await db.query("SELECT id, idp_subject, kyc_level FROM tenant WHERE id = ANY($1) ORDER BY id", [[BOOTSTRAP_TENANT_ID, FREMDER_KUNDE]]);
  assert.deepEqual(Object.fromEntries(rows.map(({ id, idp_subject, kyc_level }) => [id, [idp_subject, kyc_level]])), {
    [BOOTSTRAP_TENANT_ID]: [OWNER_SUB, KYC_LEVEL.ID_VERIFIED],
    [FREMDER_KUNDE]: [null, null],
  });
});

test("Ist OWNER_IDP_SUBJECT leer oder nur Leerzeichen, trägt der Start keine Anmeldung ein", async () => {
  await starte(db, "");
  assert.equal(await dbIdpSubject(db), null);
  const store = await starte(db, "   ");
  assert.equal(await dbIdpSubject(db), null);
  assert.equal(await mandantZuAnmeldungIn(store)("irgendwas"), null, "ohne Bindung loest nichts auf");
});

test("Bricht ein späterer Start ab, weil die Datenbankanmeldung von Hermes inzwischen die Systemrolle erbt, bekommt der Betreiber keine Anmeldung eingetragen", async (t) => {
  const lage = await anmeldungMitSystemrolle(t);
  if (!lage) return;
  await mitVerbindung(lage.adresse, async (verbindung) => {
    const datenbank = { query: (text, werte) => verbindung.query(text, werte), exec: (sql) => verbindung.query(sql) };
    await starte(datenbank, "");
    await vererbeSelbst(lage);

    await assert.rejects(starte(datenbank, OWNER_SUB), /Als Superuser ausfuehren, dann Hermes neu starten/);

    const { rows } = await verbindung.query("SELECT id, idp_subject FROM tenant");
    assert.deepEqual(rows, [{ id: BOOTSTRAP_TENANT_ID, idp_subject: null }]);
  });
});

test("Starten zwei Instanzen gleichzeitig, wird die Anmeldung des Betreibers genau einmal eingetragen, und die spaetere Instanz ueberschreibt die der frueheren nicht", async () => {
  let andereGestartet = false;
  await starte(db, OWNER_SUB, async (text) => {
    if (andereGestartet || !ANMELDUNG_SCHREIBEN.test(text)) return;
    andereGestartet = true;
    await starte(db, ANDERE_ANMELDUNG);
  });

  assert.equal(andereGestartet, true, "Ausgangslage: die zweite Instanz startet, kurz bevor die erste schreibt");
  assert.equal(await dbIdpSubject(db), ANDERE_ANMELDUNG, "die zuerst eingetragene Anmeldung bleibt");
  assert.deepEqual(await eintraege(db), [ANDERE_ANMELDUNG], "genau ein Eintrag");
});
