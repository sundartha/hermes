import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

const OTHER = "other";

async function aufbau() {
  const { store, db } = await makePgTestStore();
  await db.query(`INSERT INTO tenant (id) VALUES ($1) ON CONFLICT DO NOTHING`, [OTHER]);
  return { store, db };
}

async function anrufEinfuegen(db, { tenantId, id, texte }) {
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
     VALUES ($1, $2, $3, 'inbound', 'completed', now()::text)`,
    [id, tenantId, `tok_${id}`],
  );
  for (const text of texte) {
    await db.query(
      `INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1,$2,'caller',$3,now()::text)`,
      [id, tenantId, text],
    );
  }
}

const anzahl = async (db, tabelle, tenantId) => {
  const { rows } = await db.query(`SELECT count(*) AS n FROM ${tabelle} WHERE tenant_id=$1`, [tenantId]);
  return Number(rows[0].n);
};

test("Mandant loeschen: Anrufe nur einer anderen Instanz verschwinden aus der Datenbank und stehen in der Zaehlung", async () => {
  const { store, db } = await aufbau();
  const eigener = store.createCall({ direction: "inbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  await store.addTranscript(eigener.id, "caller", "lokal");
  await anrufEinfuegen(db, { tenantId: BOOTSTRAP_TENANT_ID, id: "call_andere_instanz", texte: ["eins", "zwei", "drei"] });
  await anrufEinfuegen(db, { tenantId: OTHER, id: "call_fremd", texte: ["bleibt"] });

  const removed = await store.anrufeDesKundenLoeschen(BOOTSTRAP_TENANT_ID);

  assert.equal(removed.calls, 2);
  assert.equal(removed.transcriptSegments, 4);
  assert.equal(await anzahl(db, "call", BOOTSTRAP_TENANT_ID), 0);
  assert.equal(await anzahl(db, "transcript_segment", BOOTSTRAP_TENANT_ID), 0);
  assert.equal(await anzahl(db, "call", OTHER), 1);
  assert.equal(await anzahl(db, "transcript_segment", OTHER), 1);
});

async function loeschenVerbieten(db) {
  await db.exec(`CREATE FUNCTION verboten() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'verboten'; END $$;
    CREATE TRIGGER call_gesperrt BEFORE DELETE ON call FOR EACH ROW EXECUTE FUNCTION verboten();`);
}

test("Mandant loeschen: verweigert die Datenbank das Loeschen, meldet Hermes den Fehler, und Anruf und Gespraechstext sind noch vollstaendig da", async () => {
  const { store, db } = await aufbau();
  await anrufEinfuegen(db, { tenantId: BOOTSTRAP_TENANT_ID, id: "call_bleibt", texte: ["eins", "zwei"] });
  await loeschenVerbieten(db);

  await assert.rejects(() => store.anrufeDesKundenLoeschen(BOOTSTRAP_TENANT_ID), /verboten/);

  assert.equal(await anzahl(db, "call", BOOTSTRAP_TENANT_ID), 1);
  assert.equal(await anzahl(db, "transcript_segment", BOOTSTRAP_TENANT_ID), 2);
  assert.equal((await store.leseCall("call_bleibt")).id, "call_bleibt");
});
