import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_auf_kunde";
const FREMD = "t_auf_fremd";
const TAG_MS = 24 * 3600 * 1000;
const vorTagen = (tage) => new Date(Date.now() - tage * TAG_MS).toISOString();

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

function runnerFuer(db, vorQuery = () => {}, vorVerbindung = async () => {}) {
  return {
    withClient: async (fn) => {
      await vorVerbindung(db);
      return fn({
        query: (text, params) => {
          vorQuery(text);
          return db.query(text, params);
        },
        exec: (sql) => db.exec(sql),
      });
    },
  };
}

async function aufbau(vorQuery, vorVerbindung) {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const roh = makePgStore(runnerFuer(db));
  await roh.init();
  for (const id of [KUNDE, FREMD]) {
    await setzeKontext(db, id);
    await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [id]);
  }
  const store = makePgStore(runnerFuer(db, vorQuery, vorVerbindung));
  await store.init();
  return { store, db };
}

async function anrufEinfuegen(db, { tenantId, id, status = "completed", endedAt = null, diagnostic = false, result = null, texte = [] }) {
  await setzeKontext(db, tenantId);
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at, diagnostic, result)
     VALUES ($1, $2, $3, 'outbound', $4, $5, $6, $7, $8)`,
    [id, tenantId, `tok_${id}`, status, vorTagen(60), endedAt, diagnostic, result && JSON.stringify(result)],
  );
  for (const text of texte) {
    await db.query(
      `INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1,$2,'caller',$3,now()::text)`,
      [id, tenantId, text],
    );
  }
}

async function zeilen(db, tenantId, sql) {
  await setzeKontext(db, tenantId);
  return (await db.query(sql)).rows;
}

const idsDerAnrufe = async (db, tenantId) =>
  (await zeilen(db, tenantId, `SELECT id FROM call ORDER BY id`)).map((zeile) => zeile.id);

async function abgelaufeneAnrufe(db, anzahl) {
  await setzeKontext(db, KUNDE);
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at)
     SELECT 'viele_' || n, $1, 'tok_viele_' || n, 'outbound', 'completed', $2, $2 FROM generate_series(1, $3::int) AS n`,
    [KUNDE, vorTagen(40), anzahl],
  );
}

async function nurErstesLoeschenScheitert(db, tenantId) {
  await db.exec(`CREATE SEQUENCE loeschversuche;
    CREATE FUNCTION erster_versuch_gesperrt() RETURNS trigger AS $$ BEGIN
      IF nextval('loeschversuche') = 1 THEN RAISE EXCEPTION 'Loeschen gesperrt'; END IF;
      RETURN OLD;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER erster_versuch_gesperrt BEFORE DELETE ON call FOR EACH ROW WHEN (OLD.tenant_id = '${tenantId}') EXECUTE FUNCTION erster_versuch_gesperrt()`);
}

async function bewachterAbgelaufenerAnruf(store, db) {
  const { id } = store.createCall({ direction: "outbound", from: "+4930555000300", to: "+4915112349921", tenantId: KUNDE });
  await store.persistCall(id);
  await setzeKontext(db, KUNDE);
  await db.query(`UPDATE call SET status = 'completed', ended_at = $1 WHERE id = $2`, [vorTagen(40), id]);
  assert.equal(store.anrufHierBewacht(id), true, "vor dem Lauf bewacht Hermes den Anruf");
  return id;
}

test("Fristen: abgelaufene beendete Anrufe aller Mandanten verschwinden aus der Datenbank, auch ohne Spiegel, aktive und frische bleiben", async () => {
  const { store, db } = await aufbau();
  await anrufEinfuegen(db, { tenantId: KUNDE, id: "alt_kunde", endedAt: vorTagen(40), texte: ["a", "b"] });
  await anrufEinfuegen(db, { tenantId: FREMD, id: "alt_fremd", endedAt: vorTagen(40) });
  await anrufEinfuegen(db, { tenantId: KUNDE, id: "frisch", endedAt: vorTagen(5) });
  await anrufEinfuegen(db, { tenantId: KUNDE, id: "aktiv_alt", status: "active", endedAt: vorTagen(40) });
  await anrufEinfuegen(db, { tenantId: KUNDE, id: "ohne_ende" });

  const removed = await store.pruneOldData(30, 7);

  assert.equal(removed.calls, 2);
  assert.deepEqual(await idsDerAnrufe(db, KUNDE), ["aktiv_alt", "frisch", "ohne_ende"]);
  assert.deepEqual(await idsDerAnrufe(db, FREMD), []);
  assert.equal((await zeilen(db, KUNDE, `SELECT 1 FROM transcript_segment`)).length, 0);
});

test("Fristen: Frist 0 loescht keine Anrufe", async () => {
  const { store, db } = await aufbau();
  await anrufEinfuegen(db, { tenantId: KUNDE, id: "alt", endedAt: vorTagen(400) });
  const removed = await store.pruneOldData(0, 7);
  assert.equal(removed.calls, 0);
  assert.deepEqual(await idsDerAnrufe(db, KUNDE), ["alt"]);
});

test("#8555 K6.3 Fristen: der Lauf hat keinen Teil fuer Diagnose-Transkripte, ein alter Anruf mit gesetzter Spalte diagnostic wird wie jeder andere behandelt", async () => {
  const { store, db } = await aufbau();
  await anrufEinfuegen(db, { tenantId: KUNDE, id: "diag_alt", diagnostic: true, endedAt: vorTagen(10), texte: ["x", "y"] });
  await anrufEinfuegen(db, { tenantId: KUNDE, id: "normal", endedAt: vorTagen(10), texte: ["n"] });

  const removed = await store.pruneOldData(30, 0);

  assert.deepEqual(removed, { calls: 0, notifications: 0, actionItems: 0, resultEvidence: 0 }, "der Lauf meldet keinen Teil fuer Diagnose-Transkripte");
  assert.deepEqual(await idsDerAnrufe(db, KUNDE), ["diag_alt", "normal"]);
  const rest = await zeilen(db, KUNDE, `SELECT call_id FROM transcript_segment ORDER BY call_id, text`);
  assert.deepEqual(rest.map((zeile) => zeile.call_id), ["diag_alt", "diag_alt", "normal"], "die Aufbewahrung loescht kein Transkript nach einer Diagnose-Frist");
});

test("Fristen: Ergebnis-Belege abgelaufener Anrufe fallen weg, die uebrige Karte bleibt", async () => {
  const { store, db } = await aufbau();
  const karte = { outcome: "ok", evidence: [{ quote: "Zitat" }] };
  await anrufEinfuegen(db, { tenantId: KUNDE, id: "alt", endedAt: vorTagen(10), result: karte });
  await anrufEinfuegen(db, { tenantId: FREMD, id: "alt_fremd", endedAt: vorTagen(10), result: karte });
  await anrufEinfuegen(db, { tenantId: KUNDE, id: "frisch", endedAt: vorTagen(2), result: karte });
  await anrufEinfuegen(db, { tenantId: KUNDE, id: "ohne_beleg", endedAt: vorTagen(10), result: { outcome: "nein" } });
  await anrufEinfuegen(db, { tenantId: KUNDE, id: "ohne_karte", endedAt: vorTagen(10) });

  const removed = await store.pruneOldData(0, 7);

  assert.equal(removed.resultEvidence, 2);
  const ergebnisse = await zeilen(db, KUNDE, `SELECT id, result FROM call ORDER BY id`);
  assert.deepEqual(ergebnisse, [
    { id: "alt", result: { outcome: "ok" } },
    { id: "frisch", result: karte },
    { id: "ohne_beleg", result: { outcome: "nein" } },
    { id: "ohne_karte", result: null },
  ]);
  assert.deepEqual((await zeilen(db, FREMD, `SELECT result FROM call`))[0].result, { outcome: "ok" });
});

test("Fristen: ein Datenbankfehler wirft und gilt nicht als nichts zu loeschen", async () => {
  let kaputt = false;
  const { store, db } = await aufbau((text) => {
    if (kaputt && text.includes("DELETE FROM call")) throw new Error("Datenbank weg");
  });
  await anrufEinfuegen(db, { tenantId: KUNDE, id: "alt", endedAt: vorTagen(40) });
  kaputt = true;
  await assert.rejects(() => store.pruneOldData(30, 7), /Datenbank weg/);
  kaputt = false;
  assert.deepEqual(await idsDerAnrufe(db, KUNDE), ["alt"]);
});

test("Fristen: Anrufe im eigenen Spiegel verschwinden mit, Benachrichtigungen werden weiter gezaehlt", async () => {
  const { store, db } = await aufbau();
  const call = store.createCall({ direction: "outbound", from: "+4930555000300", to: "+4915112349921", tenantId: KUNDE });
  await store.persistCall(call.id);
  await store.endCallRecord(call.id, "completed");
  (await store.leseCall(call.id)).endedAt = vorTagen(40);
  await setzeKontext(db, KUNDE);
  await db.query(`UPDATE call SET ended_at = $1 WHERE id = $2`, [vorTagen(40), call.id]);

  const removed = await store.pruneOldData(30, 7);

  assert.equal(removed.calls, 1);
  assert.equal(await store.leseCall(call.id), null);
});

test("Fristen: Frist 0 oder negativ gilt fuer Belege ab jetzt, auch fuer Belege von vor einer Stunde", async () => {
  const { store, db } = await aufbau();
  const vorEinerStunde = new Date(Date.now() - 3600 * 1000).toISOString();
  await anrufEinfuegen(db, { tenantId: KUNDE, id: "beleg", endedAt: vorEinerStunde, result: { evidence: [] } });

  const removed = await store.pruneOldData(0, -3);

  assert.equal(removed.resultEvidence, 1);
});

test("Fristen: ein laufender Anruf ohne Endezeit behaelt seinen Beleg, ein abgelaufener verliert nur den Beleg und behaelt Ergebnis und Fakten", async () => {
  const { store, db } = await aufbau();
  const karte = { outcome: "Termin fest.", facts: ["Preis 55 EUR"], evidence: ["woertliches Zitat"] };
  await anrufEinfuegen(db, { tenantId: KUNDE, id: "alt", endedAt: vorTagen(10), result: karte });
  await anrufEinfuegen(db, { tenantId: KUNDE, id: "laeuft", status: "active", result: karte });

  const removed = await store.pruneOldData(30, 7);

  assert.equal(removed.resultEvidence, 1, "nur der beendete Anruf zaehlt");
  assert.deepEqual(await zeilen(db, KUNDE, `SELECT id, result FROM call ORDER BY id`), [
    { id: "alt", result: { outcome: "Termin fest.", facts: ["Preis 55 EUR"] } },
    { id: "laeuft", result: karte },
  ]);
});

test("Fristen: hat ein Kunde 600 abgelaufene Anrufe, sind nach einem Lauf alle gelöscht", async () => {
  const { store, db } = await aufbau();
  await abgelaufeneAnrufe(db, 600);

  const removed = await store.pruneOldData(30, 7);

  assert.equal(removed.calls, 600);
  assert.deepEqual(await idsDerAnrufe(db, KUNDE), []);
});

test("Fristen: scheitert das Löschen bei einem Kunden, bewacht Hermes den gelöschten Anruf eines anderen Kunden nicht weiter", async () => {
  const { store, db } = await aufbau();
  const geloeschter = await bewachterAbgelaufenerAnruf(store, db);
  await anrufEinfuegen(db, { tenantId: FREMD, id: "alt_fremd", endedAt: vorTagen(40) });
  await db.exec(`CREATE FUNCTION fremd_gesperrt() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'Loeschen gesperrt'; END $$ LANGUAGE plpgsql;
    CREATE TRIGGER fremd_gesperrt BEFORE DELETE ON call FOR EACH ROW WHEN (OLD.tenant_id = '${FREMD}') EXECUTE FUNCTION fremd_gesperrt()`);

  await assert.rejects(() => store.pruneOldData(30, 7), /Loeschen gesperrt/);

  assert.deepEqual(await idsDerAnrufe(db, FREMD), ["alt_fremd"], "beim gescheiterten Kunden bleibt der Anruf");
  assert.deepEqual(await idsDerAnrufe(db, KUNDE), [], "beim anderen Kunden ist er gelöscht");
  assert.equal(store.anrufHierBewacht(geloeschter), false, "der gelöschte Anruf hängt noch im Speicher");
});

test("Fristen: scheitert das Löschen bei einem Kunden mit 500 abgelaufenen Anrufen, endet der Lauf, löscht bei den anderen Kunden weiter und holt den Rest beim nächsten Lauf nach", async () => {
  const { store, db } = await aufbau();
  await abgelaufeneAnrufe(db, 500);
  await anrufEinfuegen(db, { tenantId: FREMD, id: "zuletzt_fremd", endedAt: vorTagen(40) });
  await nurErstesLoeschenScheitert(db, KUNDE);

  await assert.rejects(() => store.pruneOldData(30, 7), /Loeschen gesperrt/);

  assert.deepEqual(await idsDerAnrufe(db, FREMD), [], "beim anderen Kunden ist der Anruf gelöscht");
  assert.equal((await idsDerAnrufe(db, KUNDE)).length, 500, "beim gescheiterten Kunden bleiben die Anrufe bis zum nächsten Lauf");

  const naechsterLauf = await store.pruneOldData(30, 7);

  assert.equal(naechsterLauf.calls, 500, "der nächste Lauf löscht die übrigen Anrufe");
  assert.deepEqual(await idsDerAnrufe(db, KUNDE), []);
});

test("Fristen: fällt die Datenbank aus, nachdem die ersten Anrufe gelöscht sind, meldet der Lauf den Fehler und bewacht die gelöschten nicht weiter", async () => {
  let faelltAus = false;
  const { store, db } = await aufbau(undefined, async (datenbank) => {
    if (faelltAus && (await idsDerAnrufe(datenbank, KUNDE)).length < 601) throw new Error("Datenbank weg");
  });
  const geloeschter = await bewachterAbgelaufenerAnruf(store, db);
  await abgelaufeneAnrufe(db, 600);
  faelltAus = true;

  await assert.rejects(() => store.pruneOldData(30, 7), /Datenbank weg/);

  assert.equal((await idsDerAnrufe(db, KUNDE)).includes(geloeschter), false, "der bewachte Anruf ist vor dem Ausfall gelöscht");
  assert.equal(store.anrufHierBewacht(geloeschter), false, "der gelöschte Anruf hängt noch im Speicher");
});
