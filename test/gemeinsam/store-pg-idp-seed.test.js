import { test } from "node:test";
import assert from "node:assert/strict";
import { neueTestdatenbank } from "../testdatenbank.js";
import { config } from "../../src/config.ts";
import { KYC_LEVEL } from "../../src/begriffe/mandant.ts";
import { makePgStore, BOOTSTRAP_TENANT_ID } from "../../src/store/pg.js";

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

async function datenbankNachErstemStart() {
  const db = await neueTestdatenbank();
  await starte(db, "");
  await db.exec(EINTRAEGE_MITZAEHLEN);
  return db;
}

test("AM6 pg: init() bindet OWNER_IDP_SUBJECT, persistiert + mandantZuAnmeldung trifft Bootstrap", async () => {
  const db = await datenbankNachErstemStart();
  const store = await starte(db, OWNER_SUB);
  assert.equal(await store.mandantZuAnmeldung(OWNER_SUB), BOOTSTRAP_TENANT_ID, "aus der Datenbank aufloesbar");
  assert.equal(await dbIdpSubject(db), OWNER_SUB, "idp_subject in der DB persistiert");

  const reopened = await starte(db, OWNER_SUB);
  assert.equal(await reopened.mandantZuAnmeldung(OWNER_SUB), BOOTSTRAP_TENANT_ID, "nach dem Neustart aufloesbar");
  assert.deepEqual(await eintraege(db), [OWNER_SUB], "der zweite Start traegt die Anmeldung nicht noch einmal ein");
});

test("Startet Hermes mit OWNER_IDP_SUBJECT, bekommt nur der Betreiber die Anmeldung und id_verified, ein fremder Kunde ohne beides bleibt ohne beides", async () => {
  const db = await datenbankNachErstemStart();
  await db.query("UPDATE tenant SET kyc_level = NULL, idp_subject = NULL WHERE id = $1", [BOOTSTRAP_TENANT_ID]);
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [FREMDER_KUNDE]);

  await starte(db, OWNER_SUB);

  const { rows } = await db.query("SELECT id, idp_subject, kyc_level FROM tenant WHERE id = ANY($1) ORDER BY id", [[BOOTSTRAP_TENANT_ID, FREMDER_KUNDE]]);
  assert.deepEqual(Object.fromEntries(rows.map(({ id, idp_subject, kyc_level }) => [id, [idp_subject, kyc_level]])), {
    [BOOTSTRAP_TENANT_ID]: [OWNER_SUB, KYC_LEVEL.ID_VERIFIED],
    [FREMDER_KUNDE]: [null, null],
  });
});

for (const [name, wert] of [["leer", ""], ["nur Leerzeichen", "   "], ["nicht gesetzt", undefined]]) {
  test(`AM6 pg: OWNER_IDP_SUBJECT ${name} -> der Start traegt keine Anmeldung ein`, async () => {
    const db = await datenbankNachErstemStart();
    const store = await starte(db, wert);
    assert.equal(await dbIdpSubject(db), null, "idp_subject bleibt NULL");
    assert.equal(await store.mandantZuAnmeldung("irgendwas"), null, "ohne Bindung loest nichts auf");
  });
}

test("AM6 pg: Leerzeichen um OWNER_IDP_SUBJECT gehoeren nicht zur eingetragenen Anmeldung", async () => {
  const db = await datenbankNachErstemStart();
  await starte(db, `  ${OWNER_SUB}  `);
  assert.equal(await dbIdpSubject(db), OWNER_SUB);
});

test("AM6 pg: eine schon eingetragene Anmeldung des Betreibers ueberschreibt ein spaeterer Start nicht", async () => {
  const db = await datenbankNachErstemStart();
  await starte(db, OWNER_SUB);
  await starte(db, ANDERE_ANMELDUNG);
  assert.equal(await dbIdpSubject(db), OWNER_SUB);
});

test("Starten zwei Instanzen gleichzeitig, wird die Anmeldung des Betreibers genau einmal eingetragen, und die spaetere Instanz ueberschreibt die der frueheren nicht", async () => {
  const db = await datenbankNachErstemStart();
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
