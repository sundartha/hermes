import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_schl_kunde";
const FREMD = "t_schl_fremd";
const ZIEL = "+4915112349933";
const ABSENDER = "+4930555000301";
const SID = "CA_schluessel_0001";
const NEUE_SID = "CA_schluessel_0002";
const KONVERSATION = "conv_schluessel_0001";

const sha256 = (wert) => createHash("sha256").update(wert).digest("hex");

const runnerFuer = (db, mitschnitt = []) => ({
  withClient: (fn) =>
    fn({
      query: (text, params) => {
        mitschnitt.push({ text, params });
        return db.query(text, params);
      },
      exec: (sql) => db.exec(sql),
    }),
});

const setzeKontext = (db, tenantId) =>
  db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db, mitschnitt) {
  const store = makePgStore(runnerFuer(db, mitschnitt));
  await store.init();
  return store;
}

async function mitMandanten(db) {
  await neueInstanz(db);
  for (const id of [KUNDE, FREMD]) {
    await setzeKontext(db, id);
    await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [id]);
  }
}

async function legeAn(store, tenantId, extra = {}) {
  const call = store.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId, ...extra });
  await store.persistCall(call.id);
  return call;
}

async function setzeAnbieterKennungAufZeile(db, { id, tenantId }, sid) {
  await setzeKontext(db, tenantId);
  await db.query(`UPDATE call SET twilio_sid = $2 WHERE id = $1`, [id, sid]);
}

const ANRUF_KENNUNGEN = new Set(["stream_token", "twilio_sid"]);

async function kennungsZeilen(db, tenantId) {
  return (await schluesselZeilen(db, tenantId)).filter((zeile) => ANRUF_KENNUNGEN.has(zeile.art));
}

async function schluesselZeilen(db, tenantId) {
  await setzeKontext(db, tenantId);
  const { rows } = await db.query(`SELECT art, wert_hash, call_id, tenant_id FROM anruf_schluessel ORDER BY art`);
  return rows;
}

test("SCHLUESSEL-1: ein Anruf von Instanz A wird bei Instanz B ueber Stream-Token und Anbieter-Kennung gefunden", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await mitMandanten(db);
  const [a, b, c] = [await neueInstanz(db), await neueInstanz(db), await neueInstanz(db)];
  const call = await legeAn(a, KUNDE, { twilioSid: SID });
  await db.query("DELETE FROM anruf_schluessel WHERE art = 'stream_token'");
  const nachToken = await b.aktiveAnrufeMitSchluessel("streamToken", call.streamToken);
  assert.deepEqual(nachToken.map(({ id, tenantId }) => ({ id, tenantId })), [{ id: call.id, tenantId: KUNDE }]);
  const nachSid = await c.leseCall(SID);
  assert.equal(nachSid.id, call.id);
  assert.equal(nachSid.streamToken, call.streamToken);
  assert.equal((await c.leseCall(call.id)).id, call.id);
});

test("SCHLUESSEL-2: die Suche setzt den Mandanten-Kontext genau einmal und geht nicht alle Mandanten durch", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await mitMandanten(db);
  const mitschnitt = [];
  const [a, b] = [await neueInstanz(db), await neueInstanz(db, mitschnitt)];
  const call = await legeAn(a, FREMD);
  mitschnitt.length = 0;
  await b.aktiveAnrufeMitSchluessel("streamToken", call.streamToken);
  const kontexte = mitschnitt.filter((eintrag) => eintrag.text.includes("set_config")).map((eintrag) => eintrag.params);
  assert.deepEqual(kontexte, [[FREMD]]);
});

test("SCHLUESSEL-3: die Schluesseltabelle haelt nur Pruefsummen und nennt Token und Kennung nie im Klartext", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await mitMandanten(db);
  const a = await neueInstanz(db);
  const call = await legeAn(a, KUNDE, { twilioSid: SID });
  const zeilen = await schluesselZeilen(db, KUNDE);
  assert.deepEqual(zeilen, [
    { art: "nummer_an", wert_hash: sha256(ZIEL), call_id: call.id, tenant_id: KUNDE },
    { art: "nummer_von", wert_hash: sha256(ABSENDER), call_id: call.id, tenant_id: KUNDE },
    { art: "stream_token", wert_hash: sha256(call.streamToken), call_id: call.id, tenant_id: KUNDE },
    { art: "twilio_sid", wert_hash: sha256(SID), call_id: call.id, tenant_id: KUNDE },
  ]);
  const text = JSON.stringify(zeilen);
  assert.equal(text.includes(call.streamToken), false);
  assert.equal(text.includes(SID), false);
  assert.equal(text.includes(ZIEL), false);
  assert.equal(text.includes(ABSENDER), false);
});

test("SCHLUESSEL-5: ueber Stream-Token und Gespraechskennung findet Hermes weder einen beendeten noch einen unbekannten Anruf", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await mitMandanten(db);
  const [a, b] = [await neueInstanz(db), await neueInstanz(db)];
  const call = await legeAn(a, KUNDE, { elevenlabsConversationId: KONVERSATION });
  await a.endCallRecord(call.id, "completed");
  assert.deepEqual(await b.aktiveAnrufeMitSchluessel("streamToken", call.streamToken), []);
  assert.deepEqual(await b.aktiveAnrufeMitSchluessel("konversation", KONVERSATION), []);
  assert.deepEqual(await b.aktiveAnrufeMitSchluessel("streamToken", "gibt-es-nicht"), []);
});

test("SCHLUESSEL-6: ein Lesefehler der Datenbank wirft und gilt nie als nicht gefunden", async (t) => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await mitMandanten(db);
  const [a, b] = [await neueInstanz(db), await neueInstanz(db)];
  const call = await legeAn(a, KUNDE);
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), sucheUeberAlleKunden("call"));
  const protokoll = [];
  t.mock.method(console, "error", (...teile) => protokoll.push(teile));
  await assert.rejects(b.aktiveAnrufeMitSchluessel("streamToken", call.streamToken), { message: stoerung.meldung });
  assert.deepEqual(protokoll, [["[pg] aktive anrufe lesen fehlgeschlagen:", stoerung.meldung]]);
  await stoerung.beheben();
});

test("SCHLUESSEL-7: eine spaeter gesetzte Anbieter-Kennung wird gefunden, die alte nicht mehr", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await mitMandanten(db);
  const [a, ohne, neu, alt, aktuell] = [0, 1, 2, 3, 4].map(() => neueInstanz(db));
  const [anlegen, vorher, danach, spaeter, jetzt] = await Promise.all([a, ohne, neu, alt, aktuell]);
  const call = await legeAn(anlegen, KUNDE);
  assert.equal(await vorher.leseCall(SID), null);
  assert.equal((await kennungsZeilen(db, KUNDE)).length, 1);
  await setzeAnbieterKennungAufZeile(db, call, SID);
  call.twilioSid = SID;
  assert.equal((await danach.leseCall(SID)).id, call.id);
  await setzeAnbieterKennungAufZeile(db, call, NEUE_SID);
  call.twilioSid = NEUE_SID;
  assert.equal(await spaeter.leseCall(SID), null);
  assert.equal((await jetzt.leseCall(NEUE_SID)).id, call.id);
  assert.equal((await kennungsZeilen(db, KUNDE)).length, 2);
});

test("SCHLUESSEL-8: mit dem Anruf verschwinden seine Schluessel", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await mitMandanten(db);
  const a = await neueInstanz(db);
  const call = await legeAn(a, KUNDE, { twilioSid: SID });
  assert.equal((await schluesselZeilen(db, KUNDE)).length, 4);
  await db.query(`DELETE FROM call WHERE id = $1`, [call.id]);
  assert.deepEqual(await schluesselZeilen(db, KUNDE), []);
});

test("SCHLUESSEL-9: ein laufender Anruf wird ueber seine Anruf-ID uebernommen, ein unbekannter nicht", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await mitMandanten(db);
  const a = await neueInstanz(db);
  const call = await legeAn(a, KUNDE);
  const b = await neueInstanz(db);
  assert.equal((await b.attachActiveCall(call.id)).id, call.id);
  assert.equal(await b.attachActiveCall("call_gibt_es_nicht"), null);
});

test("SCHLUESSEL-11: zwei gleichzeitige Uebernahmen desselben Anrufs liefern denselben Eintrag", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await mitMandanten(db);
  const a = await neueInstanz(db);
  const call = await legeAn(a, KUNDE, { twilioSid: SID });
  const b = await neueInstanz(db);
  const [ersteSuche, zweiteSuche] = await Promise.all([
    b.attachActiveCall(call.id),
    b.attachActiveCall(call.id),
  ]);
  assert.deepEqual([ersteSuche.id, ersteSuche.status], [zweiteSuche.id, zweiteSuche.status]);
});
