import assert from "node:assert/strict";
import { test } from "node:test";

import { skriptLaufGegenTestdatenbank } from "./skript-lauf-pg.js";
import { makePgStoreMitSperre } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";

const SKRIPT = "scripts/erase-tenant.js";
const MANDANT = "t_loeschen";
const ANDERER_MANDANT = "t_bleibt";
const EIGENE_NUMMER = "+4915100000777";
const EIGENE_NUMMER_DES_ANDEREN = "+4915100000888";
const ANGERUFENE_NUMMER = "+4915112345678";
const GEHEIMER_TEXT = "Mein Geheimnis lautet 98765";
const ZWEITER_TEXT = "Dann passt der Donnerstag";
const EXIT_OK = 0;
const EXIT_VERWEIGERT = 1;
const ANRUF_ZEIT = "2026-01-01T00:00:00.000Z";

const MANDANT_SQL = `INSERT INTO tenant (id, status, idp_subject, country, private_number)
  VALUES ($1, 'active', $1, 'DE', $2) ON CONFLICT (id) DO NOTHING`;
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164,
  to_e164, goal, started_at, max_duration_s, provider)
  VALUES ($1, $2, $3, 'outbound', 'completed', '+4930555000401', $4, 'Testziel', $5, 600, 'telnyx')`;
const SEGMENT_SQL = `INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1,$2,$3,$4,$5)`;
const ANRUFE_SQL = "SELECT id FROM call WHERE tenant_id = $1 ORDER BY id";
const SEGMENTE_SQL = "SELECT text FROM transcript_segment WHERE tenant_id = $1 ORDER BY text";
const EIGENE_NUMMER_SQL = "SELECT private_number FROM tenant WHERE id = $1";
const HANDY_GEMERKT_SQL = "UPDATE tenant SET handy_fenster_bis = now() + interval '10 minutes', handy_anrufer = $2 WHERE id = $1";
const HANDY_SQL = "SELECT private_number, handy_fenster_bis, handy_anrufer FROM tenant WHERE id = $1";

async function datenbank() {
  const db = await neueTestdatenbank();
  await db.exec("CREATE ROLE migrations_rolle NOLOGIN NOSUPERUSER NOBYPASSRLS CREATEROLE; GRANT CREATE ON SCHEMA public TO migrations_rolle; SET ROLE migrations_rolle;");
  const runner = { withClient: (arbeit) => arbeit({ query: (t, w) => db.query(t, w), exec: (sql) => db.exec(sql) }) };
  await makePgStoreMitSperre(runner).init();
  return db;
}

async function imMandanten(db, tenantId, [text, werte = []]) {
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
  return (await db.query(text, werte)).rows;
}

async function mandantMitAnruf(db, tenantId, { anrufId, eigeneNummer = null, zeilen = [] }) {
  await imMandanten(db, tenantId, [MANDANT_SQL, [tenantId, eigeneNummer]]);
  await imMandanten(db, tenantId, [ANRUF_SQL, [anrufId, tenantId, `tok_${anrufId}`, ANGERUFENE_NUMMER, ANRUF_ZEIT]]);
  for (const [rolle, text] of zeilen) await imMandanten(db, tenantId, [SEGMENT_SQL, [anrufId, tenantId, rolle, text, ANRUF_ZEIT]]);
}

async function mandantMitGespraech(db, { eigeneNummer = null } = {}) {
  await mandantMitAnruf(db, MANDANT, {
    anrufId: "call_loeschen_1",
    eigeneNummer,
    zeilen: [
      ["caller", GEHEIMER_TEXT],
      ["agent", ZWEITER_TEXT],
    ],
  });
}

async function verbieten(db, tabelle, ereignis) {
  await db.exec(`CREATE FUNCTION verboten() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'verboten'; END $$;
    CREATE TRIGGER ${tabelle}_gesperrt BEFORE ${ereignis} ON ${tabelle} FOR EACH ROW EXECUTE FUNCTION verboten();`);
}

function ohnePersonendaten(ausgabe) {
  assert.doesNotMatch(ausgabe, new RegExp(GEHEIMER_TEXT), "die Ausgabe darf den Transkripttext nicht enthalten");
  assert.ok(!ausgabe.includes(EIGENE_NUMMER), "die Ausgabe darf die eigene Nummer nicht enthalten");
  assert.ok(!ausgabe.includes(ANGERUFENE_NUMMER), "die Ausgabe darf keine Telefonnummer des Mandanten enthalten");
}

test("mit --confirm: Anruf und zwei Transkriptzeilen sind aus der Datenbank geloescht, die Zaehlerzeile nennt calls=1 und transcriptSegments=2, Exit 0", async () => {
  const db = await datenbank();
  await mandantMitGespraech(db);
  const ergebnis = await skriptLaufGegenTestdatenbank(db, [SKRIPT, MANDANT, "--confirm"]);
  assert.equal(ergebnis.status, EXIT_OK, ergebnis.ausgabe);
  assert.doesNotMatch(ergebnis.ausgabe, /undefined/, `die Zaehlerzeile muss echte Zahlen aus der Datenbank nennen: ${ergebnis.ausgabe}`);
  assert.match(ergebnis.ausgabe, /geloescht:.*calls=1 transcriptSegments=2/s, `die Zaehlerzeile muss calls=1 und transcriptSegments=2 nennen: ${ergebnis.ausgabe}`);
  assert.deepEqual(await imMandanten(db, MANDANT, [ANRUFE_SQL, [MANDANT]]), []);
  assert.deepEqual(await imMandanten(db, MANDANT, [SEGMENTE_SQL, [MANDANT]]), []);
  ohnePersonendaten(ergebnis.ausgabe);
});

test("mit --confirm: Anruf, Gespraechstext und eigene Nummer eines anderen Mandanten bleiben beim Loeschen des ersten unberuehrt", async () => {
  const db = await datenbank();
  await mandantMitGespraech(db, { eigeneNummer: EIGENE_NUMMER });
  await mandantMitAnruf(db, ANDERER_MANDANT, { anrufId: "call_bleibt_1", eigeneNummer: EIGENE_NUMMER_DES_ANDEREN, zeilen: [["caller", ZWEITER_TEXT]] });
  const ergebnis = await skriptLaufGegenTestdatenbank(db, [SKRIPT, MANDANT, "--confirm"]);
  assert.equal(ergebnis.status, EXIT_OK, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /calls=1 transcriptSegments=2/, `nur der Anruf des geloeschten Mandanten wird gezaehlt: ${ergebnis.ausgabe}`);
  assert.deepEqual(await imMandanten(db, ANDERER_MANDANT, [ANRUFE_SQL, [ANDERER_MANDANT]]), [{ id: "call_bleibt_1" }]);
  assert.deepEqual(await imMandanten(db, ANDERER_MANDANT, [SEGMENTE_SQL, [ANDERER_MANDANT]]), [{ text: ZWEITER_TEXT }]);
  assert.deepEqual(await imMandanten(db, ANDERER_MANDANT, [EIGENE_NUMMER_SQL, [ANDERER_MANDANT]]), [{ private_number: EIGENE_NUMMER_DES_ANDEREN }]);
});

test("ohne Argumente oder ohne --confirm löscht das Skript nichts, nennt seinen Aufruf und endet mit 1", async (t) => {
  const db = await datenbank();
  await mandantMitGespraech(db, { eigeneNummer: EIGENE_NUMMER });
  for (const { name, argumente } of [
    { name: "ohne Argumente", argumente: [] },
    { name: "ohne --confirm", argumente: [MANDANT] },
  ]) {
    await t.test(name, async () => {
      const ergebnis = await skriptLaufGegenTestdatenbank(db, [SKRIPT, ...argumente]);
      assert.equal(ergebnis.status, EXIT_VERWEIGERT, ergebnis.ausgabe);
      assert.match(ergebnis.ausgabe, /Aufruf: node scripts\/erase-tenant\.js/);
      assert.deepEqual(await imMandanten(db, MANDANT, [ANRUFE_SQL, [MANDANT]]), [{ id: "call_loeschen_1" }]);
      assert.deepEqual(await imMandanten(db, MANDANT, [SEGMENTE_SQL, [MANDANT]]), [{ text: ZWEITER_TEXT }, { text: GEHEIMER_TEXT }]);
      assert.deepEqual(await imMandanten(db, MANDANT, [EIGENE_NUMMER_SQL, [MANDANT]]), [{ private_number: EIGENE_NUMMER }]);
    });
  }
});

test("mit --confirm und hinterlegter eigener Nummer: danach ist die eigene Nummer in der Datenbank leer und die Zeile nennt privateNumber=1", async () => {
  const db = await datenbank();
  await mandantMitGespraech(db, { eigeneNummer: EIGENE_NUMMER });
  const ergebnis = await skriptLaufGegenTestdatenbank(db, [SKRIPT, MANDANT, "--confirm"]);
  assert.equal(ergebnis.status, EXIT_OK, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /geloescht:.*calls=1 transcriptSegments=2.*privateNumber=1/s, `die Zaehlerzeile muss die echten Zahlen nennen: ${ergebnis.ausgabe}`);
  assert.deepEqual(await imMandanten(db, MANDANT, [EIGENE_NUMMER_SQL, [MANDANT]]), [{ private_number: null }]);
  ohnePersonendaten(ergebnis.ausgabe);
});

test("mit --confirm und nur gemerktem Anrufer vom Handy-Verbinden: danach sind Fenster und Nummer leer, und ein zweiter Lauf loescht nichts mehr", async () => {
  const db = await datenbank();
  await mandantMitGespraech(db);
  await imMandanten(db, MANDANT, [HANDY_GEMERKT_SQL, [MANDANT, EIGENE_NUMMER]]);
  const erster = await skriptLaufGegenTestdatenbank(db, [SKRIPT, MANDANT, "--confirm"]);
  assert.equal(erster.status, EXIT_OK, erster.ausgabe);
  assert.match(erster.ausgabe, /geloescht:.*privateNumber=1/s, `die Zaehlerzeile nennt die geloeschte Nummer: ${erster.ausgabe}`);
  assert.deepEqual(await imMandanten(db, MANDANT, [HANDY_SQL, [MANDANT]]), [{ private_number: null, handy_fenster_bis: null, handy_anrufer: null }]);
  ohnePersonendaten(erster.ausgabe);
  const zweiter = await skriptLaufGegenTestdatenbank(db, [SKRIPT, MANDANT, "--confirm"]);
  assert.equal(zweiter.status, EXIT_OK, zweiter.ausgabe);
  assert.match(zweiter.ausgabe, /geloescht:.*privateNumber=0/s, `beim zweiten Lauf gibt es nichts mehr zu loeschen: ${zweiter.ausgabe}`);
});

test("verweigert die Datenbank das Loeschen der Anrufe, endet das Skript ohne Erfolgszeile mit Exit ungleich 0 und Anruf samt Transkript bleiben", async () => {
  const db = await datenbank();
  await mandantMitGespraech(db, { eigeneNummer: EIGENE_NUMMER });
  await verbieten(db, "call", "DELETE");
  const ergebnis = await skriptLaufGegenTestdatenbank(db, [SKRIPT, MANDANT, "--confirm"]);
  assert.doesNotMatch(ergebnis.ausgabe, /geloescht:/, `scheitert das Loeschen, darf das Skript keinen Erfolg melden: ${ergebnis.ausgabe}`);
  assert.notEqual(ergebnis.status, EXIT_OK, `scheitert das Loeschen, muss das Skript mit Fehler enden: ${ergebnis.ausgabe}`);
  assert.ok(ergebnis.ausgabe.trim().length > 0, "scheitert das Loeschen, muss das Skript eine Fehlermeldung ausgeben");
  assert.deepEqual(await imMandanten(db, MANDANT, [ANRUFE_SQL, [MANDANT]]), [{ id: "call_loeschen_1" }]);
  assert.deepEqual(await imMandanten(db, MANDANT, [SEGMENTE_SQL, [MANDANT]]), [{ text: ZWEITER_TEXT }, { text: GEHEIMER_TEXT }]);
  ohnePersonendaten(ergebnis.ausgabe);
});

test("bleibt die eigene Nummer stehen, weil das Schreiben des Mandanten scheitert, endet das Skript ohne Erfolgszeile mit Exit ungleich 0", async () => {
  const db = await datenbank();
  await mandantMitGespraech(db, { eigeneNummer: EIGENE_NUMMER });
  await verbieten(db, "tenant", "UPDATE");
  const ergebnis = await skriptLaufGegenTestdatenbank(db, [SKRIPT, MANDANT, "--confirm"]);
  assert.doesNotMatch(ergebnis.ausgabe, /geloescht:/, `bleibt die eigene Nummer stehen, darf das Skript keinen Erfolg melden: ${ergebnis.ausgabe}`);
  assert.notEqual(ergebnis.status, EXIT_OK, `bleibt die eigene Nummer stehen, muss das Skript mit Fehler enden: ${ergebnis.ausgabe}`);
  assert.ok(ergebnis.ausgabe.trim().length > 0, "bleibt die eigene Nummer stehen, muss das Skript eine Fehlermeldung ausgeben");
  assert.ok(!ergebnis.ausgabe.includes(EIGENE_NUMMER), "die Ausgabe darf die eigene Nummer nicht enthalten");
});
