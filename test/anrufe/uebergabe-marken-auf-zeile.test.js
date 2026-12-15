import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";
import { OWNER_TEST_NUMBER } from "../helpers.js";

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "", vorspannWahlAbgelehnt: true });
const { makePgStore, pgliteAlsRolleOhneSuperuser } = await import("../pg-helpers.js");

const KUNDE = "t_6759_marken_kunde";
const ENDE = "2026-12-08T10:00:00.000Z";
const MARKE_VON_A = "2026-12-08T09:50:00.000Z";
const MARKE_VON_B = "2026-12-08T09:55:00.000Z";
const FEHLERTEXT_DER_DATENBANK = "marke gesperrt 6759";
const UNBEKANNT = "call_gibt_es_nicht_6759";
const HTTP_OK = 200;
const ANRUFER = "+4915112346759";
const ERSTER_ANSPRUCH = "2026-12-08T09:40:00.000Z";
const ZWEITER_ANSPRUCH = "2026-12-08T09:45:00.000Z";
const ANSPRUCH_LOG = "nachlauf_anspruch grund=";
const UEBERGABE_GESCHEITERT = "el_uebergabe_gescheitert";
const FEHLERTEXT_RUECKFALL_MARKE = "rueckfall-marke gesperrt 6759";
const GENAU_EINE_ZEILE = 1;
const ZEITGRENZE_MS = 120_000;
const LEERES_UPDATE_GESPERRT_SQL = `CREATE FUNCTION leeres_update_gesperrt() RETURNS trigger AS $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM geaendert) THEN RAISE EXCEPTION 'anspruch abgelehnt 6759'; END IF;
  RETURN NULL; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER leeres_update_gesperrt AFTER UPDATE ON call REFERENCING NEW TABLE AS geaendert
  FOR EACH STATEMENT EXECUTE FUNCTION leeres_update_gesperrt()`;
const LEERES_UPDATE_FREI_SQL = `DROP TRIGGER leeres_update_gesperrt ON call; DROP FUNCTION leeres_update_gesperrt()`;
const RUECKFALL_MARKE_GESPERRT_SQL = `CREATE FUNCTION rueckfall_marke_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION '${FEHLERTEXT_RUECKFALL_MARKE}'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER rueckfall_marke_gesperrt BEFORE UPDATE ON call FOR EACH ROW
  WHEN (NEW.el_fallback_at IS DISTINCT FROM OLD.el_fallback_at) EXECUTE FUNCTION rueckfall_marke_gesperrt()`;
const RUECKFALL_MARKE_FREI_SQL = `DROP TRIGGER rueckfall_marke_gesperrt ON call; DROP FUNCTION rueckfall_marke_gesperrt()`;
const JEDES_SCHREIBEN_GESPERRT_SQL = `CREATE FUNCTION zeile_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION 'zeile geschrieben 6759'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER zeile_gesperrt BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION zeile_gesperrt()`;

const MARKEN = [
  { name: "markInboundElFallback", spalte: "el_fallback_at" },
  { name: "markInboundElNachlaufStarted", spalte: "el_nachlauf_started_at" },
];

const markeGesperrtSql = (spalte) => `CREATE FUNCTION marke_gesperrt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION '${FEHLERTEXT_DER_DATENBANK}'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER marke_gesperrt BEFORE UPDATE ON call FOR EACH ROW
  WHEN (NEW.${spalte} IS DISTINCT FROM OLD.${spalte}) EXECUTE FUNCTION marke_gesperrt()`;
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
  const db = await pgliteAlsRolleOhneSuperuser();
  await neueInstanz(db);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const a = await neueInstanz(db);
  const call = a.createCall({ direction: "inbound", from: "+4915112346759", to: "+4930555006759", goal: "Anruf annehmen", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  await a.drainFlushes();
  return { db, a, callId: call.id };
}

async function markeAufZeile(db, callId, spalte) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query(`SELECT status, ${spalte} AS marke FROM call WHERE id = $1`, [callId]);
  const zeile = rows[0];
  return { status: zeile.status, marke: zeile.marke ? new Date(zeile.marke).toISOString() : null };
}

async function fehlerVon(schreiben) {
  try {
    await schreiben();
    return null;
  } catch (fehler) {
    return fehler;
  }
}

for (const { name, spalte } of MARKEN) {
  test(`6759 K1: ${name}: eine Instanz ohne Kopie des Anrufs setzt die Marke fuer den Anruf von A, und sie steht danach auf der Zeile`, async () => {
    const { db, callId } = await mitAnruf();
    const b = await neueInstanz(db);

    const ergebnis = await b[name](callId, MARKE_VON_B);
    await b.drainFlushes();

    assert.equal(ergebnis?.changed, true, `B ohne Kopie setzt mit ${name} die Marke auf dem Anruf von A, statt ihn nicht zu finden`);
    assert.equal((await markeAufZeile(db, callId, spalte)).marke, MARKE_VON_B, `die Marke von B ohne Kopie steht in ${spalte} auf der Zeile`);
  });

  test(`6759 K1: ${name}: B hat den Anruf vorher gelesen, A setzt danach die Marke, und B setzt sie nicht noch einmal`, async () => {
    const { db, a, callId } = await mitAnruf();
    const b = await neueInstanz(db);
    await b.attachActiveCall(callId);
    await a[name](callId, MARKE_VON_A);
    await a.drainFlushes();

    const ergebnis = await b[name](callId, MARKE_VON_B);
    await b.drainFlushes();

    assert.equal(ergebnis?.changed, false, `B erkennt mit ${name} die Marke von A auf der Zeile, nicht den Stand seiner alten Kopie`);
    assert.equal((await markeAufZeile(db, callId, spalte)).marke, MARKE_VON_A, `in ${spalte} bleibt die Marke von A stehen`);
  });

  test(`6759 K1: ${name}: B hat den Anruf vorher gelesen, A setzt danach die Marke, und das Speichern von B loescht sie nicht`, async () => {
    const { db, a, callId } = await mitAnruf();
    const b = await neueInstanz(db);
    await b.attachActiveCall(callId);
    await a[name](callId, MARKE_VON_A);
    await a.drainFlushes();
    assert.equal((await markeAufZeile(db, callId, spalte)).marke, MARKE_VON_A);

    await b.save();
    await b.drainFlushes();

    assert.equal((await markeAufZeile(db, callId, spalte)).marke, MARKE_VON_A, `das Speichern der alten Kopie von B ueberschreibt ${spalte} von A nicht`);
  });

  test(`6759 K6: ${name}: lehnt die Datenbank das Schreiben ab, bekommt der Aufrufer den Fehler, die Zeile bleibt, und der Anruf endet trotzdem`, async () => {
    const { db, a, callId } = await mitAnruf();
    await db.exec(markeGesperrtSql(spalte));

    const fehler = await fehlerVon(() => a[name](callId, MARKE_VON_A));
    await fehlerVon(() => a.drainFlushes());

    assert.match(String(fehler?.message), new RegExp(FEHLERTEXT_DER_DATENBANK), `${name} meldet die Ablehnung der Datenbank an den Aufrufer`);
    assert.equal((await markeAufZeile(db, callId, spalte)).marke, null, `nach dem abgelehnten ${name} steht keine Marke in ${spalte}`);
    await a.setCallEndedAt(callId, "completed", ENDE);
    assert.equal((await markeAufZeile(db, callId, spalte)).status, "completed", `nach dem abgelehnten ${name} endet der Anruf trotzdem`);
  });

  test(`6759 K6: ${name}: eine abgelehnte Marke holt das naechste Speichern nicht nach`, async () => {
    const { db, a, callId } = await mitAnruf();
    await db.exec(markeGesperrtSql(spalte));
    await fehlerVon(() => a[name](callId, MARKE_VON_A));
    await fehlerVon(() => a.drainFlushes());
    await db.exec(SPERRE_AUFHEBEN_SQL);

    await a.save();
    await a.drainFlushes();

    assert.equal((await markeAufZeile(db, callId, spalte)).marke, null, `das Speichern nach dem abgelehnten ${name} schreibt die Marke nicht auf die Zeile`);
  });

  test(`6759 K19: ${name}: ohne Kennung des Anrufs dasselbe Ergebnis wie fuer einen unbekannten, wirft nicht und schreibt nichts`, async () => {
    const { db, a } = await mitAnruf();
    const ohneKennung = undefined;
    await db.exec(JEDES_SCHREIBEN_GESPERRT_SQL);

    const unbekannt = await a[name](UNBEKANNT, MARKE_VON_A);
    const ergebnis = await a[name](ohneKennung, MARKE_VON_A);

    assert.equal(ergebnis?.changed, false, `${name} ohne Kennung setzt keine Marke und wirft nicht`);
    assert.deepEqual(ergebnis, unbekannt, `${name} ohne Kennung liefert dasselbe Ergebnis wie fuer einen unbekannten Anruf`);
  });
}

async function fassadeMitEingehendemAnruf() {
  const { db } = laufendesHermes();
  const speicher = await import("../../src/store.js");
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1) ON CONFLICT (id) DO NOTHING`, [KUNDE]);
  const call = speicher.createCall({ direction: "inbound", from: ANRUFER, to: "+4930555006759", goal: "Anruf annehmen", tenantId: KUNDE, provider: "telnyx" });
  await speicher.persistCall(call.id);
  await speicher.drainFlushes();
  return { speicher, db, callId: call.id };
}

const zeilenGeschrieben = new EventEmitter();

function zeilenVon(t, kanal) {
  const zeilen = [];
  t.mock.method(console, kanal, (...teile) => {
    zeilen.push(teile.map(String).join(" "));
    zeilenGeschrieben.emit("aenderung");
  });
  return zeilen;
}

test("6759 K1: beanspruecheInboundElNachlauf: hat eine andere Instanz den Nachlauf schon auf der Zeile beansprucht, liefert der Speicher-Eingang den Anruf mit changed false und laesst ihre Marke stehen", async () => {
  const { speicher, db, callId } = await fassadeMitEingehendemAnruf();
  await setzeKontext(db, KUNDE);
  await db.query(`UPDATE call SET el_nachlauf_started_at = $2 WHERE id = $1`, [callId, MARKE_VON_A]);

  const ergebnis = await speicher.beanspruecheInboundElNachlauf(callId, MARKE_VON_B);
  await speicher.drainFlushes();

  assert.equal(ergebnis?.changed, false, "der Nachlauf, den eine andere Instanz schon beansprucht hat, wird nicht noch einmal gestartet (changed false)");
  assert.equal(ergebnis?.call?.id, callId, "der Speicher-Eingang liefert beim verlorenen Anspruch den Anruf mit");
  assert.equal((await markeAufZeile(db, callId, "el_nachlauf_started_at")).marke, MARKE_VON_A, "die Marke der anderen Instanz bleibt auf der Zeile stehen");
});

test("6759 K20: beanspruecheInboundElNachlauf: ist der Nachlauf auf dieser Instanz schon beansprucht, beansprucht ein zweiter Ausloeser ihn nicht noch einmal in der Datenbank, auch wenn sie den Anspruch ablehnen wuerde", async (t) => {
  const { speicher, db, callId } = await fassadeMitEingehendemAnruf();
  const erster = await speicher.beanspruecheInboundElNachlauf(callId, ERSTER_ANSPRUCH);
  await speicher.drainFlushes();
  assert.equal(erster?.changed, true, "der erste Nachlauf-Ausloeser gewinnt den Anspruch");
  await db.exec(LEERES_UPDATE_GESPERRT_SQL);
  t.after(() => db.exec(LEERES_UPDATE_FREI_SQL));
  const protokoll = zeilenVon(t, "log");

  const zweiter = {};
  const fehler = await fehlerVon(async () => {
    zweiter.ergebnis = await speicher.beanspruecheInboundElNachlauf(callId, ZWEITER_ANSPRUCH);
  });

  assert.equal(fehler, null, "der zweite Nachlauf-Ausloeser wirft nicht");
  assert.deepEqual(protokoll.filter((zeile) => zeile.includes(ANSPRUCH_LOG)), [], "der schon beanspruchte Nachlauf wird nicht noch einmal in der Datenbank beansprucht, also kein gescheiterter Anspruch im Log");
  assert.equal(zweiter.ergebnis?.changed, false, "der zweite Nachlauf-Ausloeser liefert schon beansprucht (changed false) und startet keinen zweiten Nachlauf");
  assert.equal(zweiter.ergebnis?.call?.elNachlaufStartedAt, ERSTER_ANSPRUCH, "der zweite Ausloeser liefert die bestehende Marke des ersten Anspruchs");
  assert.equal((await markeAufZeile(db, callId, "el_nachlauf_started_at")).marke, ERSTER_ANSPRUCH, "auf der Zeile bleibt die Marke des ersten Anspruchs");
});

async function formular(pfad, felder) {
  const antwort = await laufendesHermes().aufwaermen(pfad, {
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
    const { rows } = await db.query(`SELECT id, failure_reason FROM call WHERE ${spalte} = $1`, [wert]);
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

test("6759 K6: scheitert die Uebergabe an ElevenLabs und lehnt die Datenbank die Rueckfall-Marke ab, hoert der Anrufer denselben Fehlersatz, der Grund steht auf der Zeile, und genau eine Logzeile nennt Schritt und Fehlertext", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ueblich = await rueckfall(await wartenderEingang("v3:6759-marke-ueblich"));
  assert.equal(ueblich.status, HTTP_OK);
  const eingang = await wartenderEingang("v3:6759-marke-abgelehnt");
  await laufendesHermes().db.exec(RUECKFALL_MARKE_GESPERRT_SQL);
  t.after(() => laufendesHermes().db.exec(RUECKFALL_MARKE_FREI_SQL));
  const fehlerzeilen = zeilenVon(t, "error");

  const antwort = await rueckfall(eingang);

  assert.deepEqual(antwort, ueblich, "der Anrufer hoert denselben Fehlersatz wie ohne abgelehnte Rueckfall-Marke");
  await grundAufZeile(t, eingang.callId, UEBERGABE_GESCHEITERT);
  await laufendesHermes().warteBis(t, () => fehlerzeilen.some((zeile) => zeile.includes(FEHLERTEXT_RUECKFALL_MARKE)), [zeilenGeschrieben]);
  const zeilenMitFehler = fehlerzeilen.filter((zeile) => zeile.includes(FEHLERTEXT_RUECKFALL_MARKE));
  assert.equal(zeilenMitFehler.length, GENAU_EINE_ZEILE, `genau eine Logzeile nennt die abgelehnte Rueckfall-Marke:\n${fehlerzeilen.join("\n")}`);
  assert.match(zeilenMitFehler[0], /vermerk/, "die Logzeile nennt den Schritt (vermerk) neben dem Fehlertext");
});
