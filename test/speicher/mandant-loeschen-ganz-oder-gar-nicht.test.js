import assert from "node:assert/strict";
import { test } from "node:test";

import { mitSchritten } from "../../src/store/eingang.js";
import { BOOTSTRAP_TENANT_ID, makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_ganz_oder_gar_nicht";
const ANDERER = "t_bleibt_stehen";
const ANRUF_DES_KUNDEN = "call_kunde_1";
const ANRUF_DES_ANDEREN = "call_anderer_1";
const TABELLEN = ["call", "transcript_segment", "action_item", "notification"];

const runnerFuer = (db) => ({
  withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
});

const kontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function mandantMitGespraech(db, { tenantId, anrufId, zeilen }) {
  await kontext(db, tenantId);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [tenantId]);
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
     VALUES ($1, $2, $3, 'inbound', 'completed', now()::text)`,
    [anrufId, tenantId, `tok_${anrufId}`],
  );
  for (const text of zeilen) {
    await db.query(
      `INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1,$2,'caller',$3,now()::text)`,
      [anrufId, tenantId, text],
    );
  }
  await db.query(
    `INSERT INTO action_item (id, tenant_id, call_id, text, type, done, created_at)
     VALUES ($1, $2, $3, 'Rueckruf', 'todo', false, now()::text)`,
    [`ai_${anrufId}`, tenantId, anrufId],
  );
  await db.query(
    `INSERT INTO notification (id, tenant_id, title, body, call_id, at) VALUES ($1, $2, 'Anruf', '', $3, now()::text)`,
    [`nt_${anrufId}`, tenantId, anrufId],
  );
}

async function bestand(db, tenantId) {
  await kontext(db, tenantId);
  const zeilen = {};
  for (const tabelle of TABELLEN) {
    const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${tabelle} WHERE tenant_id = $1`, [tenantId]);
    zeilen[tabelle] = rows[0].n;
  }
  return zeilen;
}

const VOLLER_BESTAND = { call: 1, transcript_segment: 2, action_item: 1, notification: 1 };
const LEERER_BESTAND = { call: 0, transcript_segment: 0, action_item: 0, notification: 0 };

async function vorbereiten() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const store = makePgStore(runnerFuer(db));
  await store.init();
  await mandantMitGespraech(db, { tenantId: KUNDE, anrufId: ANRUF_DES_KUNDEN, zeilen: ["Guten Tag", "Bis Donnerstag"] });
  await mandantMitGespraech(db, { tenantId: ANDERER, anrufId: ANRUF_DES_ANDEREN, zeilen: ["Bleibt", "Auch das bleibt"] });
  await kontext(db, BOOTSTRAP_TENANT_ID);
  return { db, store };
}

async function verbieten(db, tabelle) {
  await db.exec(`CREATE OR REPLACE FUNCTION verboten() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'verboten'; END $$;
    CREATE TRIGGER ${tabelle}_gesperrt BEFORE DELETE ON ${tabelle} FOR EACH ROW EXECUTE FUNCTION verboten();`);
}

const erlauben = (db, tabelle) => db.exec(`DROP TRIGGER ${tabelle}_gesperrt ON ${tabelle};`);

for (const tabelle of ["notification", "action_item"]) {
  test(`scheitert das Loeschen von ${tabelle}, lehnt anrufeDesKundenLoeschen ab und Anruf, beide Transkriptzeilen, Aktionspunkt und Benachrichtigung des Mandanten bleiben`, async () => {
    const { db, store } = await vorbereiten();
    await verbieten(db, tabelle);

    await assert.rejects(store.anrufeDesKundenLoeschen(KUNDE), /verboten/, `scheitert ${tabelle}, muss anrufeDesKundenLoeschen mit dem Fehler ablehnen`);

    assert.deepEqual(
      await bestand(db, KUNDE),
      VOLLER_BESTAND,
      `scheitert ${tabelle}, darf vom Mandanten nichts geloescht sein, weder Anrufe noch Transkripte`,
    );
    assert.deepEqual(await bestand(db, ANDERER), VOLLER_BESTAND);
  });

  test(`nach gescheitertem Loeschen von ${tabelle} und behobener Ursache loescht ein zweiter Lauf alles und meldet calls=1 und transcriptSegments=2`, async () => {
    const { db, store } = await vorbereiten();
    await verbieten(db, tabelle);
    await assert.rejects(store.anrufeDesKundenLoeschen(KUNDE), /verboten/);
    await erlauben(db, tabelle);
    await kontext(db, BOOTSTRAP_TENANT_ID);

    const removed = await store.anrufeDesKundenLoeschen(KUNDE);

    assert.equal(removed.calls, 1, "der zweite Lauf muss den noch vorhandenen Anruf zaehlen, nicht 0");
    assert.equal(removed.transcriptSegments, 2, "der zweite Lauf muss die noch vorhandenen Transkriptzeilen zaehlen, nicht 0");
    assert.deepEqual(await bestand(db, KUNDE), LEERER_BESTAND);
    assert.deepEqual(await bestand(db, ANDERER), VOLLER_BESTAND);
  });
}

test("im Erfolgsfall unter einer Rolle ohne RLS-Umgehung und fremdem Kontext ist der Mandant ganz weg, der andere unveraendert, die Zaehlung stimmt", async () => {
  const { db, store } = await vorbereiten();

  const removed = await store.anrufeDesKundenLoeschen(KUNDE);

  assert.equal(removed.calls, 1);
  assert.equal(removed.transcriptSegments, 2);
  assert.deepEqual(await bestand(db, KUNDE), LEERER_BESTAND);
  assert.deepEqual(await bestand(db, ANDERER), VOLLER_BESTAND);
});

const runnerMitAbrissBeimZuruecknehmen = (db, verworfen) => mitSchritten({
  withClient: (arbeit) =>
    arbeit(
      {
        query: async (text, werte) => {
          if (text !== "ROLLBACK") return db.query(text, werte);
          await db.query(text, werte);
          throw new Error("Verbindung beim Zuruecknehmen abgerissen");
        },
        exec: (sql) => db.exec(sql),
      },
      (fehler) => verworfen.push(fehler),
    ),
});

test("scheitert nach gescheitertem Loeschen auch das Zuruecknehmen, wird die Verbindung verworfen und anrufeDesKundenLoeschen lehnt mit dem urspruenglichen Fehler ab", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const verworfen = [];
  const store = makePgStore(runnerMitAbrissBeimZuruecknehmen(db, verworfen));
  await store.init();
  await mandantMitGespraech(db, { tenantId: KUNDE, anrufId: ANRUF_DES_KUNDEN, zeilen: ["Guten Tag", "Bis Donnerstag"] });
  await kontext(db, BOOTSTRAP_TENANT_ID);
  await verbieten(db, "notification");

  await assert.rejects(store.anrufeDesKundenLoeschen(KUNDE), /verboten/);

  assert.equal(verworfen.length, 1, "scheitert das Zuruecknehmen, muss die Verbindung verworfen werden, statt mit offener Transaktion in den Pool zu gehen");
  assert.match(verworfen[0].message, /abgerissen/);
});
