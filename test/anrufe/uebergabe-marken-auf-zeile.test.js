import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, oeffneFassadeAufPglite, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_6759_marken_kunde";
const ENDE = "2026-12-08T10:00:00.000Z";
const MARKE_VON_A = "2026-12-08T09:50:00.000Z";
const MARKE_VON_B = "2026-12-08T09:55:00.000Z";
const FEHLERTEXT_DER_DATENBANK = "marke gesperrt 6759";
const UNBEKANNT = "call_gibt_es_nicht_6759";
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

test("6759 K1: beanspruecheInboundElNachlauf: hat eine andere Instanz den Nachlauf schon auf der Zeile beansprucht, liefert der Speicher-Eingang den Anruf mit changed false und laesst ihre Marke stehen", async () => {
  const { speicher, db } = await oeffneFassadeAufPglite();
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const call = speicher.createCall({ direction: "inbound", from: "+4915112346759", to: "+4930555006759", goal: "Anruf annehmen", tenantId: KUNDE, provider: "telnyx" });
  await speicher.persistCall(call.id);
  await speicher.drainFlushes();
  await setzeKontext(db, KUNDE);
  await db.query(`UPDATE call SET el_nachlauf_started_at = $2 WHERE id = $1`, [call.id, MARKE_VON_A]);

  const ergebnis = await speicher.beanspruecheInboundElNachlauf(call.id, MARKE_VON_B);
  await speicher.drainFlushes();

  assert.equal(ergebnis?.changed, false, "der Nachlauf, den eine andere Instanz schon beansprucht hat, wird nicht noch einmal gestartet (changed false)");
  assert.equal(ergebnis?.call?.id, call.id, "der Speicher-Eingang liefert beim verlorenen Anspruch den Anruf mit");
  assert.equal((await markeAufZeile(db, call.id, "el_nachlauf_started_at")).marke, MARKE_VON_A, "die Marke der anderen Instanz bleibt auf der Zeile stehen");
});
