import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { starteHermesImTestprozess } from "../abrechnung/server-mit-testdatenbank.js";
import { OWNER_TEST_NUMBER } from "../helpers.js";

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "", vorspannWahlAbgelehnt: true });
const { makePgStore, testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");

const KUNDE = "t_6759_marken_kunde";
const ENDE = "2026-12-08T10:00:00.000Z";
const MARKE_VON_A = "2026-12-08T09:50:00.000Z";
const MARKE_VON_B = "2026-12-08T09:55:00.000Z";
const FEHLERTEXT_DER_DATENBANK = "marke gesperrt 6759";
const UNBEKANNT = "call_gibt_es_nicht_6759";
const HTTP_OK = 200;
const ANRUFER = "+4915112346759";
const UEBERGABE_GESCHEITERT = "el_uebergabe_gescheitert";
const FEHLERTEXT_RUECKFALL_MARKE = "rueckfall-marke gesperrt 6759";
const ZEITGRENZE_MS = 120_000;
const RUECKFALL_MARKE_GESPERRT_SQL = `CREATE FUNCTION rueckfall_marke_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION '${FEHLERTEXT_RUECKFALL_MARKE}'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER rueckfall_marke_gesperrt BEFORE UPDATE ON call FOR EACH ROW
  WHEN (NEW.el_fallback_at IS DISTINCT FROM OLD.el_fallback_at) EXECUTE FUNCTION rueckfall_marke_gesperrt()`;
const RUECKFALL_MARKE_FREI_SQL = `DROP TRIGGER rueckfall_marke_gesperrt ON call; DROP FUNCTION rueckfall_marke_gesperrt()`;
const JEDES_SCHREIBEN_GESPERRT_SQL = `CREATE FUNCTION zeile_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION 'zeile geschrieben 6759'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER zeile_gesperrt BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION zeile_gesperrt()`;

const MARKE_GESPERRT_SQL = `CREATE FUNCTION marke_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION '${FEHLERTEXT_DER_DATENBANK}'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER marke_gesperrt BEFORE UPDATE ON call FOR EACH ROW
  WHEN (NEW.el_fallback_at IS DISTINCT FROM OLD.el_fallback_at) EXECUTE FUNCTION marke_gesperrt()`;
const SPERRE_AUFHEBEN_SQL = `DROP TRIGGER marke_gesperrt ON call`;

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function mitAnruf() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await neueInstanz(db);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "inbound", from: "+4915112346759", to: "+4930555006759", goal: "Anruf annehmen", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  return { db, a, callId: call.id };
}

async function markeAufZeile(db, callId) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query("SELECT status, el_fallback_at AS marke FROM call WHERE id = $1", [callId]);
  const zeile = rows[0];
  return { status: zeile.status, marke: zeile.marke ? new Date(zeile.marke).toISOString() : null };
}

test("6759 K1: scheitert die Uebergabe an ElevenLabs bei einer Instanz, die den Anruf nicht selbst angenommen hat, steht der Rueckfall danach am Anruf", async () => {
  const { db, callId } = await mitAnruf();
  const b = await neueInstanz(db);

  const ergebnis = await b.markInboundElFallback(callId, MARKE_VON_B);

  assert.equal(ergebnis?.changed, true, "B setzt die Marke auf dem Anruf von A, statt ihn nicht zu finden");
  assert.equal((await markeAufZeile(db, callId)).marke, MARKE_VON_B);
});

test("6759 K1: hat eine Instanz den Rueckfall schon vermerkt, vermerkt ihn eine zweite nicht noch einmal, auch wenn sie den Anruf vorher gelesen hat", async () => {
  const { db, a, callId } = await mitAnruf();
  const b = await neueInstanz(db);
  await b.attachActiveCall(callId);
  await a.markInboundElFallback(callId, MARKE_VON_A);

  const ergebnis = await b.markInboundElFallback(callId, MARKE_VON_B);

  assert.equal(ergebnis?.changed, false, "B erkennt die Marke von A auf der Zeile, nicht den Stand seiner alten Kopie");
  assert.equal((await markeAufZeile(db, callId)).marke, MARKE_VON_A, "die Marke von A bleibt stehen");
});

test("6759 K6: lehnt die Datenbank den Rueckfall-Vermerk ab, erfaehrt der Aufrufer den Fehler, am Anruf steht kein Rueckfall, und der Anruf endet trotzdem", async () => {
  const { db, a, callId } = await mitAnruf();
  await db.exec(MARKE_GESPERRT_SQL);

  await assert.rejects(async () => a.markInboundElFallback(callId, MARKE_VON_A), new RegExp(FEHLERTEXT_DER_DATENBANK));
  assert.equal((await markeAufZeile(db, callId)).marke, null);
  await a.setCallEndedAt(callId, "completed", ENDE);
  assert.equal((await markeAufZeile(db, callId)).status, "completed");
});

test("6759 K6: einen abgelehnten Rueckfall-Vermerk holt das naechste Schreiben am selben Anruf nicht nach", async () => {
  const { db, a, callId } = await mitAnruf();
  await db.exec(MARKE_GESPERRT_SQL);
  await assert.rejects(async () => a.markInboundElFallback(callId, MARKE_VON_A));
  await db.exec(SPERRE_AUFHEBEN_SQL);

  await a.recordCostProfile(callId, KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI);

  assert.equal((await markeAufZeile(db, callId)).marke, null);
});

test("6759 K19: ein Rueckfall-Vermerk ohne Kennung des Anrufs wirkt wie einer fuer einen unbekannten Anruf: kein Fehler, nichts geschrieben", async () => {
  const { db, a } = await mitAnruf();
  const ohneKennung = undefined;
  await db.exec(JEDES_SCHREIBEN_GESPERRT_SQL);

  const unbekannt = await a.markInboundElFallback(UNBEKANNT, MARKE_VON_A);
  const ergebnis = await a.markInboundElFallback(ohneKennung, MARKE_VON_A);

  assert.equal(ergebnis?.changed, false);
  assert.deepEqual(ergebnis, unbekannt);
});

async function formular(pfad, felder) {
  const antwort = await laufendesHermes().anfrage(pfad, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(felder).toString(),
  });
  return { status: antwort.status, xml: await antwort.text() };
}

async function serverZeile(spalte, wert) {
  const { db } = laufendesHermes();
  const { rows: mandanten } = await db.query("SELECT id FROM tenant");
  for (const { id } of mandanten) {
    await setzeKontext(db, id);
    const { rows } = await db.query(`SELECT id, failure_reason, el_fallback_at FROM call WHERE ${spalte} = $1`, [wert]);
    if (rows.length > 0) return rows[0];
  }
  return null;
}

async function wartenderEingang(sid) {
  const annahme = await formular("/voice/incoming", { CallSid: sid, From: ANRUFER, To: OWNER_TEST_NUMBER.e164 });
  assert.equal(annahme.status, HTTP_OK);
  assert.match(annahme.xml, /el-rueckfall/);
  const call = await serverZeile("twilio_sid", sid);
  return { sid, callId: call.id };
}

const grundAufZeile = (t, callId, grund) => laufendesHermes().warteBis(t, async () => (await serverZeile("id", callId))?.failure_reason === grund);

const rueckfall = ({ sid, callId }) => formular(`/voice/el-rueckfall?callId=${callId}&quelle=dial`, { CallSid: sid });

test("6759 K6: scheitert die Uebergabe an ElevenLabs und lehnt die Datenbank die Rueckfall-Marke ab, hoert der Anrufer trotzdem denselben Fehlersatz, und der Grund steht am Anruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ueblich = await rueckfall(await wartenderEingang("v3:6759-marke-ueblich"));
  assert.equal(ueblich.status, HTTP_OK);
  const eingang = await wartenderEingang("v3:6759-marke-abgelehnt");
  await laufendesHermes().db.exec(RUECKFALL_MARKE_GESPERRT_SQL);
  t.after(() => laufendesHermes().db.exec(RUECKFALL_MARKE_FREI_SQL));

  const antwort = await rueckfall(eingang);

  assert.deepEqual(antwort, ueblich, "der Anrufer hoert denselben Fehlersatz wie ohne abgelehnte Rueckfall-Marke");
  await grundAufZeile(t, eingang.callId, UEBERGABE_GESCHEITERT);
  assert.equal((await serverZeile("id", eingang.callId)).el_fallback_at, null, "Vorbedingung: die Datenbank hat die Rueckfall-Marke abgelehnt");
});
