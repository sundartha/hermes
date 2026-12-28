import assert from "node:assert/strict";
import { test } from "node:test";

import { abfragenWaehrend, zaehlend } from "../gemeinsam/abfragen-zaehlen.js";
import { poolAufPglite } from "../abrechnung/server-mit-testdatenbank.js";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";

const ZIEL = "+4915112348322";
const WENIGE = 10;
const VIELE = 200;
const MIT_ANRUFEN = 12;
const MIT_ANRUFEN_VIELE = 60;

const KUNDE_BEGINN = "t_8322_";
const kunde = (nr) => `${KUNDE_BEGINN}${String(nr).padStart(4, "0")}`;
const absender = (nr) => `+49305558${String(nr).padStart(5, "0")}`;

async function datenbankOeffnen() {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) };
  await makePgStore(runner).init();
  const { rows } = await db.query(
    `SELECT current_user AS rolle, string_agg(quote_ident(tablename), ', ') AS tabellen FROM pg_tables
      WHERE schemaname = 'public' AND tablename NOT IN ('schema_migrations', 'nummer_lebend_zahl')`,
  );
  return { db, runner, ...rows[0] };
}

const datenbankFuerViele = await datenbankOeffnen();
const datenbankFuerWenige = await datenbankOeffnen();
const datenbankFuer = (anzahl) => (anzahl === VIELE ? datenbankFuerViele : datenbankFuerWenige);

const dienstVerbindung = { db: datenbankFuerWenige.db, zaehler: { abfragen: 0 }, nachAbfrage: null };
async function gezaehlt(abfrage) {
  dienstVerbindung.zaehler.abfragen += 1;
  const ergebnis = await abfrage();
  if (dienstVerbindung.nachAbfrage) await dienstVerbindung.nachAbfrage();
  return ergebnis;
}
poolAufPglite({
  query: (text, werte) => gezaehlt(() => dienstVerbindung.db.query(text, werte)),
  exec: (sql) => gezaehlt(() => dienstVerbindung.db.exec(sql)),
});
const { config } = await import("../../src/config.ts");
Object.assign(config.store, pgSpeicherKonfiguration("postgres://hintergrundlaeufe.invalid/hermes"));
const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);

async function alsBetreiber(db, sql, werte) {
  const { rows } = await db.query("SELECT current_user AS rolle");
  await db.query("RESET ROLE");
  const ergebnis = await db.query(sql, werte);
  await db.query(`SET ROLE ${rows[0].rolle}`);
  return ergebnis.rows;
}

async function datenbankLeeren({ db, rolle, tabellen }) {
  await db.exec("ROLLBACK");
  await db.exec(`SET ROLE ${rolle};
    TRUNCATE ${tabellen};
    UPDATE nummer_lebend_zahl SET anzahl = 0;`);
}

async function datenbankMitKunden(anzahl) {
  const datenbank = datenbankFuer(anzahl);
  const { db } = datenbank;
  await datenbankLeeren(datenbank);
  const messend = zaehlend(datenbank.runner);
  const store = makePgStore(messend.runner);
  await store.init();
  const kunden = Array.from({ length: anzahl }, (_, nr) => kunde(nr));
  await alsBetreiber(db, "INSERT INTO tenant (id, status, idp_subject) SELECT id, 'active', id FROM unnest($1::text[]) AS id", [kunden]);
  const vergeben = { nr: 0 };
  const naechsterAbsender = () => {
    vergeben.nr += 1;
    return absender(vergeben.nr);
  };
  return { db, store, anzahl, zaehler: messend.zaehler, naechsterAbsender };
}

async function kundenzahlPruefen(welt) {
  const [{ zahl }] = await alsBetreiber(welt.db, "SELECT count(*)::int AS zahl FROM tenant WHERE starts_with(id, $1)", [KUNDE_BEGINN]);
  assert.equal(zahl, welt.anzahl, "die Welt hat nicht die Kundenzahl, für die gemessen wird");
}

const NEUE_KENNUNG = "to_jsonb((zeile ->> 'id') || '_' || nr)";
const BESTAND = {
  call: NEUE_KENNUNG,
  usage: NEUE_KENNUNG,
  usage_event: NEUE_KENNUNG,
  anruf_kosten: NEUE_KENNUNG,
  action_item: NEUE_KENNUNG,
  notification: NEUE_KENNUNG,
  transcript_segment: "to_jsonb(nextval(pg_get_serial_sequence('transcript_segment', 'id')))",
};

async function bestandVomErstenKundenAufAlleKopieren(welt, bestandAnlegen) {
  const { id: callId } = await bestandAnlegen(kunde(0));
  for (const [tabelle, neueKennung] of Object.entries(BESTAND))
    await alsBetreiber(
      welt.db,
      `INSERT INTO ${tabelle}
        SELECT kopie.* FROM (SELECT to_jsonb(t) AS zeile FROM ${tabelle} t WHERE tenant_id = $1) AS vorlage
        CROSS JOIN unnest($3::text[]) WITH ORDINALITY AS ziel (kunde, nr)
        CROSS JOIN LATERAL jsonb_populate_record(NULL::${tabelle},
          replace(zeile::text, $2, $2 || '_' || nr)::jsonb || jsonb_build_object('id', ${neueKennung}, 'tenant_id', kunde, 'stream_token', (zeile ->> 'stream_token') || '_' || nr)) AS kopie`,
      [kunde(0), callId, Array.from({ length: welt.anzahl - 1 }, (_, nr) => kunde(nr + 1))],
    );
}

async function anrufAnlegen(welt, tenantId) {
  const call = welt.store.createCall({ direction: "outbound", from: welt.naechsterAbsender(), to: ZIEL, goal: "Test 8322", tenantId, provider: "telnyx" });
  await welt.store.persistCall(call.id);
  return call;
}

async function ohneKontext(db) {
  await db.query("SELECT set_config('app.current_tenant', '', false)");
}

async function sichtbareAnrufeOhneKontext(db) {
  const { rows } = await db.query("SELECT count(*)::int AS zahl FROM call");
  return rows[0].zahl;
}

async function laufendeAnrufeLesen(welt) {
  await kundenzahlPruefen(welt);
  await ohneKontext(welt.db);
  return abfragenWaehrend(welt.zaehler, () => welt.store.aktiveAnrufeAlle());
}

async function vierLaufendeAnrufe(kundenZahl) {
  const welt = await datenbankMitKunden(kundenZahl);
  const erwartet = [];
  erwartet.push(await anrufAnlegen(welt, kunde(2)));
  erwartet.push(await anrufAnlegen(welt, kunde(5)));
  erwartet.push(await anrufAnlegen(welt, kunde(5)));
  erwartet.push(await anrufAnlegen(welt, kunde(9)));
  for (const nr of [5, 7]) await welt.store.endCallRecord((await anrufAnlegen(welt, kunde(nr))).id);
  return { welt, erwartet };
}

test("laufende Anrufe: ohne laufenden Anruf liest der Lauf bei 10 und bei 200 Kunden mit genau einer Abfrage", async () => {
  const wenige = await laufendeAnrufeLesen(await datenbankMitKunden(WENIGE));
  const viele = await laufendeAnrufeLesen(await datenbankMitKunden(VIELE));
  assert.deepEqual(wenige.ergebnis, []);
  assert.deepEqual(viele.ergebnis, []);
  assert.equal(wenige.abfragen, 1, "bei 10 Kunden ohne laufenden Anruf");
  assert.equal(viele.abfragen, 1, "bei 200 Kunden ohne laufenden Anruf");
});

test("laufende Anrufe: der Lauf liefert genau die laufenden Anrufe, nach Kunde und Anlage sortiert, ohne den beendeten", async () => {
  const { welt, erwartet } = await vierLaufendeAnrufe(MIT_ANRUFEN);
  const { ergebnis } = await laufendeAnrufeLesen(welt);
  assert.deepEqual(
    ergebnis.map((call) => [call.tenantId, call.id]),
    erwartet.map((call) => [call.tenantId, call.id]),
  );
  assert.ok(ergebnis.every((call) => call.status === "active"));
});

test("laufende Anrufe: die Zahl der Abfragen hängt nur an den Kunden mit laufendem Anruf, nicht an allen Kunden", async () => {
  const wenige = await laufendeAnrufeLesen((await vierLaufendeAnrufe(MIT_ANRUFEN)).welt);
  const viele = await laufendeAnrufeLesen((await vierLaufendeAnrufe(MIT_ANRUFEN_VIELE)).welt);
  assert.equal(wenige.ergebnis.length, 4);
  assert.equal(viele.ergebnis.length, 4);
  assert.equal(viele.abfragen, wenige.abfragen, `bei ${MIT_ANRUFEN} und bei ${MIT_ANRUFEN_VIELE} Kunden, von denen 3 telefonieren`);
});

test("laufende Anrufe: nach dem Lesen aller laufenden Anrufe hängt kein Kundenkontext an der Verbindung", async () => {
  const { welt } = await vierLaufendeAnrufe(MIT_ANRUFEN);
  await anrufAnlegen(welt, kunde(MIT_ANRUFEN - 1));
  const { ergebnis } = await laufendeAnrufeLesen(welt);
  assert.equal(ergebnis.length, 5);
  assert.equal(await sichtbareAnrufeOhneKontext(welt.db), 0, "ohne Kontext darf keine Anrufzeile sichtbar sein");
});

test("laufende Anrufe: nach dem Lesen der laufenden Anrufe eines Kunden hängt kein Kundenkontext an der Verbindung", async () => {
  const { welt, erwartet } = await vierLaufendeAnrufe(MIT_ANRUFEN);
  await ohneKontext(welt.db);
  const gelesen = await welt.store.activeCallsForSql(kunde(5));
  assert.deepEqual(
    gelesen.map((call) => call.id),
    erwartet.filter((call) => call.tenantId === kunde(5)).map((call) => call.id),
  );
  assert.equal(await sichtbareAnrufeOhneKontext(welt.db), 0, "ohne Kontext darf keine Anrufzeile sichtbar sein");
});

async function imKunden(db, tenantId, [sql, werte]) {
  await db.query("BEGIN");
  await db.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
  const { rows } = await db.query(sql, werte);
  await db.query("COMMIT");
  return rows;
}

const eineStundeVergeht = (db) => alsBetreiber(db, "UPDATE vorspann_zustand SET expires_at = expires_at - interval '1 hour'");

const LOESCHSPERRE = "Zeile laesst sich nicht loeschen 9479";

async function loeschenGesperrt(t, { welt, tabelle, tenantId, vergleich = "=" }) {
  await welt.db.exec(`CREATE FUNCTION loeschsperre_9479() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION '${LOESCHSPERRE}'; END $$ LANGUAGE plpgsql;
    CREATE TRIGGER loeschsperre_9479 BEFORE DELETE ON ${tabelle} FOR EACH ROW WHEN (OLD.tenant_id ${vergleich} '${tenantId}') EXECUTE FUNCTION loeschsperre_9479()`);
  const freigeben = () => welt.db.exec("DROP FUNCTION IF EXISTS loeschsperre_9479() CASCADE");
  t.after(freigeben);
  return freigeben;
}

const vormerkungenLeeren = (welt) => alsBetreiber(welt.db, "DELETE FROM mandant_arbeit");

const vorspannAnlegen = (welt, { tenantId, callId, ablauf }) =>
  imKunden(welt.db, tenantId, [
    `INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at) VALUES ($1, $2, $3, $4, now() + $5::interval)`,
    [callId, tenantId, `tok_${callId}`, `satz_${callId}`, ablauf],
  ]);

const vorspannZeilen = async (welt, tenantId) =>
  (await imKunden(welt.db, tenantId, ["SELECT call_id FROM vorspann_zustand ORDER BY call_id"])).map((zeile) => zeile.call_id);

async function imDienst(welt, lauf) {
  await ohneKontext(welt.db);
  dienstVerbindung.db = welt.db;
  return abfragenWaehrend(dienstVerbindung.zaehler, lauf);
}

const beideWelten = async (aufbauen) => [await aufbauen(WENIGE), await aufbauen(VIELE)];

async function gleichVieleAbfragen(welten, lauf, womit) {
  for (const welt of welten) await kundenzahlPruefen(welt);
  const [wenige, viele] = [await lauf(welten[0]), await lauf(welten[1])];
  assert.equal(viele.abfragen, wenige.abfragen, `${womit}: bei ${WENIGE} und bei ${VIELE} Kunden`);
  return [wenige.ergebnis, viele.ergebnis];
}

const vorspannAufraeumen = (welt) => imDienst(welt, () => speicher.vorspannZustand.raeumeAbgelaufene());

const nummerAnlegen = (welt, { tenantId, e164, status }) =>
  imKunden(welt.db, tenantId, [
    "INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ($1, $2, $3, 'telnyx', $4)",
    [`n_${e164}`, tenantId, e164, status],
  ]);

const nummernPruefen = (welt) => imDienst(welt, () => speicher.nummernVorhanden());

test("Vorspann-Aufräumen: ohne Vorspann-Zeile braucht der Lauf bei 10 und bei 200 Kunden gleich viele Abfragen", async () => {
  await gleichVieleAbfragen(await beideWelten(datenbankMitKunden), vorspannAufraeumen, "ohne Vorspann-Zeile");
});

test("Vorspann-Aufräumen: Kunden, deren Vorspann noch nicht abgelaufen ist, kosten den Lauf keine Abfrage", async () => {
  const welten = await beideWelten(datenbankMitKunden);
  for (const welt of welten)
    for (const nr of [1, 4, 8]) await vorspannAnlegen(welt, { tenantId: kunde(nr), callId: `vs_kuenftig_${nr}`, ablauf: "1 hour" });
  await gleichVieleAbfragen(welten, vorspannAufraeumen, "3 Kunden mit künftigem Vorspann");
  for (const nr of [1, 4, 8]) assert.deepEqual(await vorspannZeilen(welten[1], kunde(nr)), [`vs_kuenftig_${nr}`]);
});

test("Vorspann-Aufräumen: der Lauf löscht nur Abgelaufenes und später die künftige Zeile, ohne dass der Kunde noch etwas tut", async () => {
  const welt = await datenbankMitKunden(WENIGE);
  const A = kunde(2);
  const B = kunde(6);
  await vorspannAufraeumen(welt);
  await vorspannAnlegen(welt, { tenantId: B, callId: "vs_b_alt", ablauf: "-1 hour" });
  await vorspannAnlegen(welt, { tenantId: B, callId: "vs_b_bald", ablauf: "30 minutes" });
  await vorspannAnlegen(welt, { tenantId: A, callId: "vs_a_alt", ablauf: "-1 second" });
  await vorspannAnlegen(welt, { tenantId: A, callId: "vs_a_spaet", ablauf: "2 hours" });

  await vorspannAufraeumen(welt);
  assert.deepEqual(await vorspannZeilen(welt, B), ["vs_b_bald"], "B: nur die abgelaufene Zeile ist weg");
  assert.deepEqual(await vorspannZeilen(welt, A), ["vs_a_spaet"], "A: nur die abgelaufene Zeile ist weg");

  await vorspannAufraeumen(welt);
  assert.deepEqual(await vorspannZeilen(welt, B), ["vs_b_bald"], "B: die künftige Zeile bleibt, solange sie gilt");
  await eineStundeVergeht(welt.db);
  await vorspannAufraeumen(welt);
  assert.deepEqual(await vorspannZeilen(welt, B), [], "B: die inzwischen abgelaufene Zeile ist weg");
  assert.deepEqual(await vorspannZeilen(welt, A), ["vs_a_spaet"], "A: die noch gültige Zeile bleibt");
});

test("Vorspann-Aufräumen: der Lauf löscht die abgelaufenen Zeilen von zwei der drei Kunden, auch wenn für keinen Kunden Arbeit vorgemerkt ist", async () => {
  const welt = await datenbankMitKunden(3);
  await vorspannAnlegen(welt, { tenantId: kunde(0), callId: "vs_alt_0", ablauf: "-1 hour" });
  await vorspannAnlegen(welt, { tenantId: kunde(1), callId: "vs_gueltig_1", ablauf: "1 hour" });
  await vorspannAnlegen(welt, { tenantId: kunde(2), callId: "vs_alt_2", ablauf: "-1 hour" });
  await vormerkungenLeeren(welt);

  await vorspannAufraeumen(welt);

  assert.deepEqual(await vorspannZeilen(welt, kunde(0)), [], "Kunde 0: abgelaufen");
  assert.deepEqual(await vorspannZeilen(welt, kunde(1)), ["vs_gueltig_1"], "Kunde 1: noch gültig");
  assert.deepEqual(await vorspannZeilen(welt, kunde(2)), [], "Kunde 2: abgelaufen");
});

test("Vorspann-Aufräumen: scheitert das Löschen bei einem Kunden, sind die anderen trotzdem aufgeräumt, der Lauf meldet den Fehler, und der nächste holt den Kunden nach", async (t) => {
  const welt = await datenbankMitKunden(3);
  for (const nr of [0, 1, 2]) await vorspannAnlegen(welt, { tenantId: kunde(nr), callId: `vs_alt_${nr}`, ablauf: "-1 hour" });
  const freigeben = await loeschenGesperrt(t, { welt, tabelle: "vorspann_zustand", tenantId: kunde(1) });

  await assert.rejects(() => vorspannAufraeumen(welt), new RegExp(LOESCHSPERRE));
  assert.deepEqual(await vorspannZeilen(welt, kunde(0)), [], "Kunde 0 vor dem gescheiterten");
  assert.deepEqual(await vorspannZeilen(welt, kunde(1)), ["vs_alt_1"], "Kunde 1, bei dem das Löschen scheitert");
  assert.deepEqual(await vorspannZeilen(welt, kunde(2)), [], "Kunde 2 nach dem gescheiterten");

  await freigeben();
  await vorspannAufraeumen(welt);
  assert.deepEqual(await vorspannZeilen(welt, kunde(1)), [], "Kunde 1 im nächsten Lauf");
});

test("Startprüfung: ohne Nummer antwortet sie bei 10 und bei 200 Kunden mit gleich vielen Abfragen und false", async () => {
  const antworten = await gleichVieleAbfragen(await beideWelten(datenbankMitKunden), nummernPruefen, "ohne Nummer");
  assert.deepEqual(antworten, [false, false]);
});

test("Startprüfung: hat ein Kunde eine Nummer, auch eine freigegebene, ist die Antwort true, egal wie viele Kunden es gibt", async () => {
  for (const status of ["active", "released"]) {
    const welten = await beideWelten(datenbankMitKunden);
    for (const welt of welten) {
      await nummernPruefen(welt);
      await nummerAnlegen(welt, { tenantId: kunde(7), e164: "+4930555800777", status });
    }
    const antworten = await gleichVieleAbfragen(welten, nummernPruefen, `Nummer mit Status ${status}`);
    assert.deepEqual(antworten, [true, true], `Nummer mit Status ${status}`);
  }
});

test("Startprüfung: hat einer von drei Kunden eine Nummer, ist die Antwort true, auch wenn für keinen Kunden Arbeit vorgemerkt ist", async (t) => {
  for (const status of ["active", "released"])
    await t.test(`Nummer mit Status ${status}`, async () => {
      const welt = await datenbankMitKunden(3);
      await nummerAnlegen(welt, { tenantId: kunde(1), e164: "+4930555800777", status });
      await vormerkungenLeeren(welt);
      assert.equal((await nummernPruefen(welt)).ergebnis, true, `Kunde 1 hat eine Nummer mit Status ${status}`);
    });
});

const MINUTE_MS = 60_000;
const STUNDE_MS = 60 * MINUTE_MS;
const KOSTEN_WARTEZEIT_MS = 2 * MINUTE_MS;
const KOSTEN_FENSTER_MS = 72 * STUNDE_MS;
const iso = (ms) => new Date(ms).toISOString();
const T = Date.parse("2026-06-01T12:00:00.000Z");

const kostenLaufZu = (jetzt, bepreisteZiele = []) => ({
  seitIso: iso(jetzt - KOSTEN_FENSTER_MS),
  bisIso: iso(jetzt - KOSTEN_WARTEZEIT_MS),
  bepreisteZiele,
});

const offeneKostenLesen = (welt, jetzt, bepreisteZiele) =>
  imDienst(welt, () => speicher.anrufkosten.offeneAnrufe(kostenLaufZu(jetzt, bepreisteZiele)));
const offeneKiLesen = (welt) => imDienst(welt, () => speicher.anrufkosten.offeneKiAntworten());
const imDienstOhneMessung = async (welt, schritt) => (await imDienst(welt, schritt)).ergebnis;

async function beendeterAnruf(welt, tenantId, endeIso) {
  const call = await anrufAnlegen(welt, tenantId);
  await welt.store.markAnswered(call.id);
  await welt.store.endCallRecord(call.id);
  await imKunden(welt.db, tenantId, ["UPDATE call SET ended_at = $1 WHERE id = $2", [endeIso, call.id]]);
  return call;
}

const kostenAblegen = (welt, call, { loeschenOffen = false } = {}) =>
  imDienstOhneMessung(welt, () =>
    speicher.anrufkosten.ablegen({ tenantId: call.tenantId, callId: call.id, elevenlabsMikroUsd: 40, telnyxMinuten: 1, telnyxMikroUsd: 900, elevenlabsLoeschenOffen: loeschenOffen }),
  );

const kiAntwort = (tenantId, callId, nr) => ({
  id: `ki_8322_${nr}`, tenantId, callId, zweck: "zusammenfassung", modell: "test-modell",
  eingabeTokens: 120, cacheSchreibTokens: 0, cacheLeseTokens: 0, ausgabeTokens: 30,
});

async function kostenLaeufeAufwaermen(welt, jetzt) {
  await offeneKiLesen(welt);
  await offeneKostenLesen(welt, jetzt);
}

async function welteMitErledigtenAnrufen(anzahl) {
  const welt = await datenbankMitKunden(anzahl);
  await bestandVomErstenKundenAufAlleKopieren(welt, async (tenantId) => {
    const call = await beendeterAnruf(welt, tenantId, iso(T - STUNDE_MS));
    await kostenAblegen(welt, call);
    return call;
  });
  return welt;
}

const offen = (zeilen) => zeilen.map((zeile) => [zeile.tenantId, zeile.id]);

test("Anrufkosten und KI-Kosten: bei 10 und bei 200 Kunden mit je einem erledigten Anruf brauchen beide Läufe gleich viele Abfragen", async (t) => {
  const welten = await beideWelten(welteMitErledigtenAnrufen);

  await t.test("offene KI-Kosten: ohne Vermerk gleich viele Abfragen", async () => {
    assert.deepEqual(await gleichVieleAbfragen(welten, offeneKiLesen, "offene KI-Kosten ohne Vermerk"), [[], []]);
  });

  await t.test("offene Anrufkosten: mit erledigtem Anruf gleich viele Abfragen", async () => {
    const offeneKosten = (welt) => offeneKostenLesen(welt, T);
    assert.deepEqual(await gleichVieleAbfragen(welten, offeneKosten, "offene Anrufkosten mit erledigtem Anruf"), [[], []]);
  });
});

async function welteMitBeendetenAnrufen(anzahl) {
  const welt = await datenbankMitKunden(anzahl);
  await bestandVomErstenKundenAufAlleKopieren(welt, (tenantId) => beendeterAnruf(welt, tenantId, iso(T - STUNDE_MS)));
  return welt;
}

async function welteMitLaufenderAuswertung(anzahl) {
  const welt = await welteMitBeendetenAnrufen(anzahl);
  await alsBetreiber(welt.db, "UPDATE call SET auswertung = 'offen'");
  return welt;
}

async function welteMitKiVermerken(anzahl) {
  const welt = await welteMitBeendetenAnrufen(anzahl);
  await alsBetreiber(
    welt.db,
    `INSERT INTO anruf_ki_offen (id, tenant_id, call_id, zweck, modell, eingabe_tokens, cache_schreib_tokens, cache_lese_tokens, ausgabe_tokens, grund)
      SELECT 'ki_' || id, tenant_id, id, 'zusammenfassung', 'test-modell', 120, 0, 0, 30, 'preis' FROM call`,
  );
  return welt;
}

const alleKunden = (anzahl) => Array.from({ length: anzahl }, (_, nr) => kunde(nr));
const kundenVon = (zeilen) => zeilen.map(({ tenantId }) => tenantId).sort();

test("Anrufkosten: haben 10 oder 200 Kunden je einen fälligen Anruf, findet der Lauf alle, mit gleich vielen Abfragen", async () => {
  const welten = await beideWelten(welteMitBeendetenAnrufen);
  const [wenige, viele] = await gleichVieleAbfragen(welten, (welt) => offeneKostenLesen(welt, T), "je Kunde ein fälliger Anruf");
  assert.deepEqual(kundenVon(wenige), alleKunden(WENIGE), "bei 10 Kunden kommt von jedem genau ein Anruf");
  assert.deepEqual(kundenVon(viele), alleKunden(VIELE), "bei 200 Kunden kommt von jedem genau ein Anruf");
});

test("Anrufkosten: solange die Auswertung der Anrufe offen ist, liefert der Lauf keinen, bei 10 und bei 200 Kunden mit gleich vielen Abfragen", async () => {
  const welten = await beideWelten(welteMitLaufenderAuswertung);
  const offene = await gleichVieleAbfragen(welten, (welt) => offeneKostenLesen(welt, T), "je Kunde ein Anruf mit offener Auswertung");
  assert.deepEqual(offene, [[], []]);
});

test("KI-Kosten: haben 10 oder 200 Kunden je einen offenen Vermerk, findet der Lauf alle, mit gleich vielen Abfragen", async () => {
  const welten = await beideWelten(welteMitKiVermerken);
  const [wenige, viele] = await gleichVieleAbfragen(welten, offeneKiLesen, "je Kunde ein offener KI-Vermerk");
  assert.deepEqual(kundenVon(wenige), alleKunden(WENIGE), "bei 10 Kunden kommt von jedem genau ein Vermerk");
  assert.deepEqual(kundenVon(viele), alleKunden(VIELE), "bei 200 Kunden kommt von jedem genau ein Vermerk");
});

test("Anrufkosten: der Lauf liefert jeden Anruf, sobald er fällig ist, und lässt den Kunden los, wenn alles abgelegt ist", async () => {
  const welt = await datenbankMitKunden(WENIGE);
  await kostenLaeufeAufwaermen(welt, T);
  const leer = await offeneKostenLesen(welt, T);
  assert.deepEqual(leer.ergebnis, []);

  const A = kunde(2);
  const B = kunde(6);
  const anrufA = await beendeterAnruf(welt, A, iso(T - 10 * MINUTE_MS));
  const anrufB = await beendeterAnruf(welt, B, iso(T + 2 * STUNDE_MS));

  assert.deepEqual(offen((await offeneKostenLesen(welt, T - 9 * MINUTE_MS)).ergebnis), [], "noch ist keiner fällig");
  assert.deepEqual(offen((await offeneKostenLesen(welt, T)).ergebnis), [[A, anrufA.id]], "A ist fällig, B noch nicht");
  const spaeter = T + 3 * STUNDE_MS;
  assert.deepEqual(offen((await offeneKostenLesen(welt, spaeter)).ergebnis), [[A, anrufA.id], [B, anrufB.id]], "beide sind fällig und ohne Kostenzeile");

  await kostenAblegen(welt, anrufA);
  assert.deepEqual(offen((await offeneKostenLesen(welt, spaeter)).ergebnis), [[B, anrufB.id]], "A hat seine Kostenzeile und kommt nicht wieder");
  await kostenAblegen(welt, anrufB);
  assert.deepEqual((await offeneKostenLesen(welt, spaeter)).ergebnis, [], "nach dem Ablegen ist nichts mehr offen");
  const danach = await offeneKostenLesen(welt, spaeter);
  assert.deepEqual(danach.ergebnis, []);
  assert.equal(danach.abfragen, leer.abfragen, "A und B werden nicht mehr besucht");
});

test("Anrufkosten: ein offenes Löschen bei ElevenLabs hält den Kunden im Lauf, bis gelöscht ist oder 72 Stunden um sind, danach wird er losgelassen", async () => {
  const welt = await datenbankMitKunden(WENIGE);
  await kostenLaeufeAufwaermen(welt, T);
  const leer = await offeneKostenLesen(welt, T);
  const A = kunde(2);
  const B = kunde(6);
  const anrufA = await beendeterAnruf(welt, A, iso(T - 20 * MINUTE_MS));
  const anrufB = await beendeterAnruf(welt, B, iso(T - 10 * MINUTE_MS));
  await offeneKostenLesen(welt, T);
  for (const anruf of [anrufA, anrufB]) await kostenAblegen(welt, anruf, { loeschenOffen: true });

  for (const lauf of ["erster", "zweiter"])
    assert.deepEqual(offen((await offeneKostenLesen(welt, T)).ergebnis), [[A, anrufA.id], [B, anrufB.id]], `${lauf} Lauf nach dem Ablegen: beide Gespräche sind noch zu löschen`);

  await imDienstOhneMessung(welt, () => speicher.anrufkosten.gespraechGeloescht({ tenantId: A, callId: anrufA.id }));
  assert.deepEqual(offen((await offeneKostenLesen(welt, T)).ergebnis), [[B, anrufB.id]], "das Gespräch von A ist gelöscht, das von B noch nicht");

  const nachDemFenster = T + KOSTEN_FENSTER_MS;
  assert.deepEqual((await offeneKostenLesen(welt, nachDemFenster)).ergebnis, [], "nach 72 Stunden kommt auch B nicht mehr");
  const danach = await offeneKostenLesen(welt, nachDemFenster);
  assert.deepEqual(danach.ergebnis, []);
  assert.equal(danach.abfragen, leer.abfragen, "A und B werden nicht mehr besucht");
});

test("Anrufkosten: ein Anruf ohne Ende-Zeit oder außerhalb des Fensters hält den Kunden nicht im Lauf", async () => {
  const welt = await datenbankMitKunden(WENIGE);
  await kostenLaeufeAufwaermen(welt, T);
  const leer = await offeneKostenLesen(welt, T);

  const ohneEnde = await anrufAnlegen(welt, kunde(3));
  await imKunden(welt.db, kunde(3), ["UPDATE call SET status = 'failed', ended_at = NULL WHERE id = $1", [ohneEnde.id]]);
  await beendeterAnruf(welt, kunde(4), iso(T - KOSTEN_FENSTER_MS - STUNDE_MS));

  assert.deepEqual((await offeneKostenLesen(welt, T)).ergebnis, [], "beide Anrufe liefert der Lauf wie heute nicht");
  const danach = await offeneKostenLesen(welt, T);
  assert.deepEqual(danach.ergebnis, []);
  assert.equal(danach.abfragen, leer.abfragen, "die Kunden werden nach einem Besuch nicht mehr besucht");
});

const PREIS_NUR_AUSGEHEND_MOBIL = [{ richtung: "outbound", praefix: "+4915" }];
const VERMERKTE_ANRUFE = [
  { fall: "ohne Vermerk ist er fällig, auch wenn sein Ziel keinen Preis hat", grund: null, richtung: "outbound", nummer: "+14155550100", faellig: true },
  { fall: "kein_minutenpreis: hat sein Ziel jetzt einen Preis, ist er wieder fällig", grund: "kein_minutenpreis", richtung: "outbound", nummer: "+4915112345678", faellig: true },
  { fall: "kein_minutenpreis: hat sein Ziel weiter keinen Preis, bleibt er abgelegt", grund: "kein_minutenpreis", richtung: "outbound", nummer: "+14155550100", faellig: false },
  { fall: "kein_minutenpreis: gilt der Preis nur für die andere Richtung, bleibt er abgelegt", grund: "kein_minutenpreis", richtung: "inbound", nummer: "+4915112345678", faellig: false },
  { fall: "kein_minutenpreis: ohne Nummer bleibt er abgelegt", grund: "kein_minutenpreis", richtung: "outbound", nummer: null, faellig: false },
  { fall: "annahme_unklar: ein Preis ändert nichts, er bleibt abgelegt", grund: "annahme_unklar", richtung: "outbound", nummer: "+4915112345678", faellig: false },
  { fall: "zeiten_unbrauchbar: ein Preis ändert nichts, er bleibt abgelegt", grund: "zeiten_unbrauchbar", richtung: "outbound", nummer: "+4915112345678", faellig: false },
];

test("Anrufkosten: ein Anruf mit unbestimmbaren Kosten kommt nicht wieder, außer ihm fehlte nur der Preis und für sein Ziel gibt es jetzt einen", async (t) => {
  const welt = await datenbankMitKunden(WENIGE);
  for (const { fall, grund, richtung, nummer, faellig } of VERMERKTE_ANRUFE)
    await t.test(fall, async () => {
      const A = kunde(2);
      const { id } = await beendeterAnruf(welt, A, iso(T - STUNDE_MS));
      await imKunden(welt.db, A, ["UPDATE call SET direction = $1, to_e164 = $2 WHERE id = $3", [richtung, nummer, id]]);
      if (grund !== null) await imDienstOhneMessung(welt, () => speicher.anrufkosten.unbestimmbarVermerken({ tenantId: A, callId: id, grund }));

      const { ergebnis } = await offeneKostenLesen(welt, T, PREIS_NUR_AUSGEHEND_MOBIL);
      assert.equal(ergebnis.some((zeile) => zeile.id === id), faellig);
    });
});

test("Anrufkosten: ein nachgetragener Preis macht einen Anruf nur innerhalb von 72 Stunden nach Ende wieder fällig", async () => {
  const welt = await datenbankMitKunden(WENIGE);
  const A = kunde(2);
  const { id } = await beendeterAnruf(welt, A, iso(T));
  await imDienstOhneMessung(welt, () => speicher.anrufkosten.unbestimmbarVermerken({ tenantId: A, callId: id, grund: "kein_minutenpreis" }));

  const amEnde = await offeneKostenLesen(welt, T + KOSTEN_FENSTER_MS, PREIS_NUR_AUSGEHEND_MOBIL);
  assert.deepEqual(offen(amEnde.ergebnis), [[A, id]], "72 Stunden nach Ende ist er noch fällig");
  const danach = await offeneKostenLesen(welt, T + KOSTEN_FENSTER_MS + 1, PREIS_NUR_AUSGEHEND_MOBIL);
  assert.deepEqual(danach.ergebnis, [], "danach nicht mehr");
});

test("Anrufkosten: hat ein nachberechneter Anruf seine Kostenzeile, kommt er nur wieder, solange sein Gespräch bei ElevenLabs zu löschen ist", async () => {
  const welt = await datenbankMitKunden(WENIGE);
  const A = kunde(2);
  const anruf = await beendeterAnruf(welt, A, iso(T - STUNDE_MS));
  await imDienstOhneMessung(welt, () => speicher.anrufkosten.unbestimmbarVermerken({ tenantId: A, callId: anruf.id, grund: "kein_minutenpreis" }));
  await kostenAblegen(welt, anruf, { loeschenOffen: true });
  assert.deepEqual(offen((await offeneKostenLesen(welt, T, PREIS_NUR_AUSGEHEND_MOBIL)).ergebnis), [[A, anruf.id]], "das Gespräch ist noch zu löschen");

  await imDienstOhneMessung(welt, () => speicher.anrufkosten.gespraechGeloescht({ tenantId: A, callId: anruf.id }));
  assert.deepEqual((await offeneKostenLesen(welt, T, PREIS_NUR_AUSGEHEND_MOBIL)).ergebnis, [], "das Gespräch ist gelöscht, die Kosten stehen");
});

test("KI-Kosten: ein Vermerk kommt wie heute im Lauf, nach dem Ablegen nicht mehr, und der Kunde wird losgelassen", async () => {
  const welt = await datenbankMitKunden(WENIGE);
  await kostenLaeufeAufwaermen(welt, T);
  const leer = await offeneKiLesen(welt);
  assert.deepEqual(leer.ergebnis, []);

  const A = kunde(3);
  const anruf = await beendeterAnruf(welt, A, iso(T));
  const antwort = kiAntwort(A, anruf.id, "a");
  await imDienstOhneMessung(welt, () => speicher.anrufkosten.kiAntwortVormerken(antwort, "preis"));

  const gelesen = await offeneKiLesen(welt);
  assert.equal(gelesen.ergebnis.length, 1);
  const { erfasstAm, ...ohneZeit } = gelesen.ergebnis[0];
  assert.deepEqual(ohneZeit, { ...antwort, grund: "preis" });
  assert.ok(!Number.isNaN(Date.parse(erfasstAm)));
  assert.equal((await offeneKiLesen(welt)).ergebnis.length, 1, "solange nichts abgelegt ist, bleibt der Vermerk offen");

  await imDienstOhneMessung(welt, () => speicher.anrufkosten.kiAntwortAblegen(antwort, 77));
  assert.deepEqual((await offeneKiLesen(welt)).ergebnis, [], "nach dem Ablegen ist der Vermerk weg");
  const danach = await offeneKiLesen(welt);
  assert.deepEqual(danach.ergebnis, []);
  assert.equal(danach.abfragen, leer.abfragen, "der Kunde wird nicht mehr besucht");
});

async function laufMitEinschub({ welt, lauf, nachAbfrage, einschub }) {
  const stand = { abfragen: 0, eingeschoben: nachAbfrage === 0 };
  if (stand.eingeschoben) await einschub();
  dienstVerbindung.nachAbfrage = async () => {
    stand.abfragen += 1;
    if (stand.abfragen !== nachAbfrage) return;
    stand.eingeschoben = true;
    await einschub();
  };
  try {
    const { ergebnis } = await imDienst(welt, lauf);
    if (!stand.eingeschoben) await einschub();
    return { ergebnis, eingeschoben: stand.eingeschoben };
  } finally {
    dienstVerbindung.nachAbfrage = null;
  }
}

async function anJederStelleDesLaufs(aufbauen, pruefen) {
  for (let nachAbfrage = 0; ; nachAbfrage += 1) {
    const eingeschoben = await pruefen(await aufbauen(), nachAbfrage);
    if (!eingeschoben) return nachAbfrage;
  }
}

test("Anrufkosten: endet ein Anruf, während der Lauf läuft, liefert ihn spätestens der nächste Lauf", async () => {
  const A = kunde(1);
  const B = kunde(2);
  const aufbauen = async () => {
    const welt = await datenbankMitKunden(4);
    await kostenLaeufeAufwaermen(welt, T);
    const laufend = await anrufAnlegen(welt, A);
    await welt.store.markAnswered(laufend.id);
    const faellig = await beendeterAnruf(welt, B, iso(T - 30 * MINUTE_MS));
    return { welt, laufend, faellig };
  };
  const stellen = await anJederStelleDesLaufs(aufbauen, async ({ welt, laufend, faellig }, nachAbfrage) => {
    const anrufEndet = () =>
      alsBetreiber(welt.db, "UPDATE call SET status = 'completed', ended_at = $1 WHERE id = $2", [iso(T - 10 * MINUTE_MS), laufend.id]);
    const erster = await laufMitEinschub({ welt, lauf: () => speicher.anrufkosten.offeneAnrufe(kostenLaufZu(T)), nachAbfrage, einschub: anrufEndet });
    const naechster = (await offeneKostenLesen(welt, T)).ergebnis.map((zeile) => zeile.id);
    assert.ok(erster.ergebnis.some((zeile) => zeile.id === faellig.id), `Ende nach Abfrage ${nachAbfrage}: B ist im ersten Lauf`);
    assert.deepEqual(naechster, [laufend.id, faellig.id], `Ende nach Abfrage ${nachAbfrage}: der nächste Lauf liefert den beendeten Anruf von A`);
    return erster.eingeschoben;
  });
  assert.ok(stellen > 1, "der Einschub kam an mehr als einer Stelle des Laufs");
});

test("KI-Kosten: entsteht ein Vermerk, während der Lauf läuft, liefert ihn spätestens der nächste Lauf", async () => {
  const A = kunde(1);
  const B = kunde(2);
  const aufbauen = async () => {
    const welt = await datenbankMitKunden(4);
    await kostenLaeufeAufwaermen(welt, T);
    const anrufA = await beendeterAnruf(welt, A, iso(T));
    const anrufB = await beendeterAnruf(welt, B, iso(T));
    await imDienstOhneMessung(welt, () => speicher.anrufkosten.kiAntwortVormerken(kiAntwort(B, anrufB.id, "b"), "speicher"));
    return { welt, anrufA };
  };
  const stellen = await anJederStelleDesLaufs(aufbauen, async ({ welt, anrufA }, nachAbfrage) => {
    const vermerkEntsteht = () =>
      alsBetreiber(
        welt.db,
        `INSERT INTO anruf_ki_offen (id, tenant_id, call_id, zweck, modell, eingabe_tokens, cache_schreib_tokens, cache_lese_tokens, ausgabe_tokens, grund)
          VALUES ('ki_8322_a', $1, $2, 'zusammenfassung', 'test-modell', 120, 0, 0, 30, 'speicher')`,
        [A, anrufA.id],
      );
    const erster = await laufMitEinschub({ welt, lauf: () => speicher.anrufkosten.offeneKiAntworten(), nachAbfrage, einschub: vermerkEntsteht });
    const naechster = (await offeneKiLesen(welt)).ergebnis.map((zeile) => zeile.id);
    assert.ok(erster.ergebnis.some((zeile) => zeile.id === "ki_8322_b"), `Vermerk nach Abfrage ${nachAbfrage}: B ist im ersten Lauf`);
    assert.deepEqual(naechster, ["ki_8322_a", "ki_8322_b"], `Vermerk nach Abfrage ${nachAbfrage}: der nächste Lauf liefert den Vermerk von A`);
    return erster.eingeschoben;
  });
  assert.ok(stellen > 1, "der Einschub kam an mehr als einer Stelle des Laufs");
});

const SPRACH_FENSTER_MS = 72 * STUNDE_MS;
const sprachLaufZu = (jetzt) => iso(jetzt - SPRACH_FENSTER_MS);
const offeneSprachminutenLesen = (welt, jetzt) =>
  imDienst(welt, () => speicher.offeneSprachminuten(sprachLaufZu(jetzt)));
const sprachOffen = (zeilen) =>
  zeilen.map(({ call, ereignisVorhanden }) => [call.tenantId, call.id, ereignisVorhanden]);

async function gesprochenerAnruf(welt, { tenantId, endeIso, ereignis = true }) {
  const call = await anrufAnlegen(welt, tenantId);
  await welt.store.markAnswered(call.id);
  if (ereignis) await welt.store.endCallRecord(call.id);
  else
    await imKunden(welt.db, tenantId, [
      "UPDATE call SET status = 'completed', ended_at = $1 WHERE id = $2",
      [endeIso, call.id],
    ]);
  await imKunden(welt.db, tenantId, [
    "UPDATE call SET answered_at = $1, ended_at = $2 WHERE id = $3",
    [iso(Date.parse(endeIso) - MINUTE_MS), endeIso, call.id],
  ]);
  return call;
}

async function welteMitOffenenSprachminuten(anzahl) {
  const welt = await datenbankMitKunden(anzahl);
  await bestandVomErstenKundenAufAlleKopieren(welt, (tenantId) => gesprochenerAnruf(welt, { tenantId, endeIso: iso(T - STUNDE_MS) }));
  return welt;
}

async function welteMitAbgerechnetenAnrufen(anzahl) {
  const welt = await datenbankMitKunden(anzahl);
  await bestandVomErstenKundenAufAlleKopieren(welt, async (tenantId) => {
    const call = await gesprochenerAnruf(welt, { tenantId, endeIso: iso(T - STUNDE_MS) });
    await welt.store.markBilled(call.id);
    return call;
  });
  return welt;
}

test("Sprachminuten: bei 10 und bei 200 Kunden mit je einem abgerechneten Anruf braucht der Nachbuchlauf gleich viele Abfragen", async () => {
  const sprachminuten = (welt) => offeneSprachminutenLesen(welt, T);
  const offene = await gleichVieleAbfragen(await beideWelten(welteMitAbgerechnetenAnrufen), sprachminuten, "offene Sprachminuten mit abgerechnetem Anruf");
  assert.deepEqual(offene, [[], []]);
});

test("Sprachminuten: haben 10 oder 200 Kunden je einen offenen Anruf, findet der Nachbuchlauf alle, mit gleich vielen Abfragen", async () => {
  const welten = await beideWelten(welteMitOffenenSprachminuten);
  const [wenige, viele] = await gleichVieleAbfragen(welten, (welt) => offeneSprachminutenLesen(welt, T), "je Kunde ein offener Anruf");
  const anrufe = (offene) => offene.map(({ call }) => call);
  assert.deepEqual(kundenVon(anrufe(wenige)), alleKunden(WENIGE), "bei 10 Kunden kommt von jedem genau ein Anruf");
  assert.deepEqual(kundenVon(anrufe(viele)), alleKunden(VIELE), "bei 200 Kunden kommt von jedem genau ein Anruf");
});

test("Sprachminuten: der Nachbuchlauf findet genau die offenen Anrufe von zwei der drei Kunden, auch wenn für keinen Kunden Arbeit vorgemerkt ist", async () => {
  const welt = await datenbankMitKunden(3);
  const endeIso = iso(T - STUNDE_MS);
  const ersterAnruf = await gesprochenerAnruf(welt, { tenantId: kunde(0), endeIso });
  const abgerechnet = await gesprochenerAnruf(welt, { tenantId: kunde(1), endeIso });
  await welt.store.markBilled(abgerechnet.id);
  const dritterAnruf = await gesprochenerAnruf(welt, { tenantId: kunde(2), endeIso, ereignis: false });
  await vormerkungenLeeren(welt);

  assert.deepEqual(sprachOffen((await offeneSprachminutenLesen(welt, T)).ergebnis), [
    [kunde(0), ersterAnruf.id, true],
    [kunde(2), dritterAnruf.id, false],
  ]);
});

test("Sprachminuten: der Lauf liefert offene Anrufe, bis sie abgerechnet sind, und keinen von vor mehr als 72 Stunden", async () => {
  const welt = await datenbankMitKunden(WENIGE);
  const A = kunde(2);
  const B = kunde(5);
  const anrufA = await gesprochenerAnruf(welt, {
    tenantId: A,
    endeIso: iso(T - 10 * MINUTE_MS),
    ereignis: false,
  });
  const anrufB = await gesprochenerAnruf(welt, { tenantId: B, endeIso: iso(T - 2 * STUNDE_MS) });
  await gesprochenerAnruf(welt, {
    tenantId: kunde(7),
    endeIso: iso(T - SPRACH_FENSTER_MS - STUNDE_MS),
  });

  const erster = sprachOffen((await offeneSprachminutenLesen(welt, T)).ergebnis);
  assert.deepEqual(
    erster,
    [
      [A, anrufA.id, false],
      [B, anrufB.id, true],
    ],
    "A ohne gebuchtes Ereignis, B mit dem Ereignis aus dem Anrufende, der Anruf vor 73 h fehlt",
  );
  assert.deepEqual(
    sprachOffen((await offeneSprachminutenLesen(welt, T)).ergebnis),
    erster,
    "solange nichts abgerechnet ist, bleiben beide offen",
  );

  await welt.store.markBilled(anrufA.id);
  await welt.store.markBilled(anrufB.id);
  assert.deepEqual(
    (await offeneSprachminutenLesen(welt, T)).ergebnis,
    [],
    "nach markBilled ist nichts mehr offen",
  );
});

test("Sprachminuten: endet ein Anruf, während der Lauf läuft, liefert ihn spätestens der nächste Lauf", async () => {
  const A = kunde(1);
  const B = kunde(2);
  const aufbauen = async () => {
    const welt = await datenbankMitKunden(4);
    await offeneSprachminutenLesen(welt, T);
    const laufend = await anrufAnlegen(welt, A);
    await welt.store.markAnswered(laufend.id);
    await imKunden(welt.db, A, [
      "UPDATE call SET answered_at = $1 WHERE id = $2",
      [iso(T - 20 * MINUTE_MS), laufend.id],
    ]);
    const offenB = await gesprochenerAnruf(welt, { tenantId: B, endeIso: iso(T - 30 * MINUTE_MS) });
    return { welt, laufend, offenB };
  };
  const stellen = await anJederStelleDesLaufs(
    aufbauen,
    async ({ welt, laufend, offenB }, nachAbfrage) => {
      const anrufEndet = () =>
        alsBetreiber(welt.db, "UPDATE call SET status = 'completed', ended_at = $1 WHERE id = $2", [
          iso(T - 10 * MINUTE_MS),
          laufend.id,
        ]);
      const erster = await laufMitEinschub({
        welt,
        lauf: () => speicher.offeneSprachminuten(sprachLaufZu(T)),
        nachAbfrage,
        einschub: anrufEndet,
      });
      const naechster = (await offeneSprachminutenLesen(welt, T)).ergebnis.map(
        ({ call }) => call.id,
      );
      assert.ok(
        erster.ergebnis.some(({ call }) => call.id === offenB.id),
        `Ende nach Abfrage ${nachAbfrage}: B ist im ersten Lauf`,
      );
      assert.deepEqual(
        naechster,
        [laufend.id, offenB.id],
        `Ende nach Abfrage ${nachAbfrage}: der nächste Lauf liefert den beendeten Anruf von A`,
      );
      return erster.eingeschoben;
    },
  );
  assert.ok(stellen > 1, "der Einschub kam an mehr als einer Stelle des Laufs");
});

const imAusfallFenster = (nowMs) => speicher.speicherBereiche(speicher).ausfall.anrufeImFenster({ nowMs, windowMs: STUNDE_MS });
const fensterLesen = (welt, nowMs = T) => imDienst(welt, () => imAusfallFenster(nowMs));
const kundeUndEnde = (calls) => calls.map((call) => [call.tenantId, call.endedAt]).sort();

test("Ausfall-Wächter: ohne Anruf braucht das Lesen des Fensters bei 10 und bei 200 Kunden gleich viele Abfragen", async () => {
  const gelesen = await gleichVieleAbfragen(await beideWelten(datenbankMitKunden), fensterLesen, "Fenster ohne Anruf");
  assert.deepEqual(gelesen, [[], []]);
});

test("Ausfall-Wächter: haben 10 oder 200 Kunden je einen Anruf im Fenster, liest er alle, mit gleich vielen Abfragen", async () => {
  const welten = await beideWelten(welteMitBeendetenAnrufen);
  const [wenige, viele] = await gleichVieleAbfragen(welten, (welt) => fensterLesen(welt, T - 30 * MINUTE_MS), "je Kunde ein Anruf im Fenster");
  assert.deepEqual(kundenVon(wenige), alleKunden(WENIGE), "bei 10 Kunden kommt von jedem genau ein Anruf");
  assert.deepEqual(kundenVon(viele), alleKunden(VIELE), "bei 200 Kunden kommt von jedem genau ein Anruf");
});

test("Ausfall-Wächter: er liest genau die Anrufe im Fenster von allen Kunden, auch wenn für keinen Kunden Arbeit vorgemerkt ist", async () => {
  const welt = await datenbankMitKunden(MIT_ANRUFEN);
  const imFenster = [
    [kunde(3), iso(T - 3 * MINUTE_MS)],
    [kunde(3), iso(T - 2 * MINUTE_MS)],
    [kunde(5), iso(T - MINUTE_MS)],
  ];
  for (const [tenantId, ende] of imFenster) await beendeterAnruf(welt, tenantId, ende);
  await beendeterAnruf(welt, kunde(9), "2020-01-01T10:00:00.000Z");
  await vormerkungenLeeren(welt);

  assert.deepEqual(kundeUndEnde((await fensterLesen(welt)).ergebnis), imFenster, "der Anruf von Kunde 9 aus 2020 liegt nicht im Fenster");
});

test("Ausfall-Wächter: entsteht der erste Anruf eines Kunden, während der Wächter liest, sieht ihn spätestens der nächste Durchgang", async () => {
  const anrufA = [kunde(1), iso(T)];
  const anrufB = [kunde(2), iso(T - MINUTE_MS)];
  const aufbauen = async () => {
    const welt = await datenbankMitKunden(4);
    await fensterLesen(welt);
    await beendeterAnruf(welt, ...anrufB);
    return welt;
  };
  const stellen = await anJederStelleDesLaufs(aufbauen, async (welt, nachAbfrage) => {
    const anrufEntsteht = () =>
      alsBetreiber(
        welt.db,
        "INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at) VALUES ('call_8322_neu', $1, 'st_8322_neu', 'outbound', 'failed', $2, $2)",
        anrufA,
      );
    const erster = await laufMitEinschub({
      welt,
      lauf: () => imAusfallFenster(T),
      nachAbfrage,
      einschub: anrufEntsteht,
    });
    const naechster = await fensterLesen(welt);
    assert.ok(
      erster.ergebnis.some((call) => call.tenantId === kunde(2)),
      `Anruf nach Abfrage ${nachAbfrage}: B ist im ersten Durchgang`,
    );
    assert.deepEqual(
      kundeUndEnde(naechster.ergebnis),
      [anrufA, anrufB],
      `Anruf nach Abfrage ${nachAbfrage}: der nächste Durchgang sieht den neuen Anruf von A`,
    );
    return erster.eingeschoben;
  });
  assert.ok(stellen > 1, "der Einschub kam an mehr als einer Stelle des Laufs");
});

const TAG_MS = 24 * STUNDE_MS;
const AUFBEWAHREN_TAGE = 30;
const BELEGE_TAGE = 7;
const BELEG_KARTE = { outcome: "ok", evidence: [{ quote: "Zitat" }] };
const zeitVergeht = (ms) => steuereTestUhr({ art: "vorstellen", ms });
const aufbewahren = (welt, tage = [AUFBEWAHREN_TAGE, BELEGE_TAGE]) => imDienst(welt, () => speicher.pruneOldData(...tage));
const geloescht = (ergebnis) => ({ ...ergebnis });
const nichtsGeloescht = { calls: 0, actionItems: 0, notifications: 0, resultEvidence: 0 };

async function laufenderAnruf(welt, tenantId, { beleg = false } = {}) {
  const call = welt.store.createCall({
    direction: "outbound", from: welt.naechsterAbsender(), to: ZIEL, goal: "Test 8322", tenantId, provider: "telnyx",
  });
  await welt.store.persistCall(call.id);
  if (beleg) await imKunden(welt.db, tenantId, ["UPDATE call SET result = $1::jsonb WHERE id = $2", [JSON.stringify(BELEG_KARTE), call.id]]);
  return call;
}

async function jetztBeendeterAnruf(welt, tenantId, art) {
  const call = await laufenderAnruf(welt, tenantId, art);
  await welt.store.endCallRecord(call.id);
  return call;
}

async function postfachAmAnruf(welt, call) {
  const { item } = await welt.store.addActionItem(call.id, "Rückruf vereinbaren", "todo");
  await welt.store.toggleActionItem(call.tenantId, item.id);
  await welt.store.addNotification("Anruf beendet", "Bitte ansehen", call.id);
}

const bestandVon = async (welt, tenantId) => {
  const ids = async (sql) => (await imKunden(welt.db, tenantId, [sql])).map((zeile) => zeile.id).sort();
  return {
    anrufe: await ids("SELECT id FROM call"),
    punkte: (await ids("SELECT id FROM action_item")).length,
    meldungen: (await ids("SELECT id FROM notification")).length,
    transkripte: (await ids("SELECT call_id AS id FROM transcript_segment")).length,
    belege: (await ids("SELECT id FROM call WHERE result ? 'evidence'")).length,
  };
};

async function welteMitFrischemBestand(anzahl) {
  const welt = await datenbankMitKunden(anzahl);
  await bestandVomErstenKundenAufAlleKopieren(welt, async (tenantId) => {
    const call = await jetztBeendeterAnruf(welt, tenantId);
    await postfachAmAnruf(welt, call);
    return call;
  });
  return welt;
}

test("Aufbewahrung: bei 10 und bei 200 Kunden mit je einem frischen Anruf, Aktionspunkt und einer Meldung braucht der Lauf gleich viele Abfragen", async () => {
  steuereTestUhr({ art: "anhalten" });
  const welten = await beideWelten(welteMitFrischemBestand);
  const ergebnisse = await gleichVieleAbfragen(welten, aufbewahren, "Aufbewahrung mit frischem Bestand");
  assert.deepEqual(ergebnisse.map(geloescht), [nichtsGeloescht, nichtsGeloescht]);
  const { anrufe, ...rest } = await bestandVon(welten[1], kunde(VIELE - 1));
  assert.equal(anrufe.length, 1, "der frische Anruf bleibt");
  assert.deepEqual(rest, { punkte: 1, meldungen: 1, transkripte: 0, belege: 0 }, "frischer Punkt und frische Meldung bleiben");
});

test("Aufbewahrung: der Lauf löscht genau das Abgelaufene bei A und B, bei keinem anderen Kunden, und später das inzwischen Abgelaufene, ohne dass A noch etwas tut", async () => {
  steuereTestUhr({ art: "anhalten" });
  const welt = await datenbankMitKunden(WENIGE);
  await aufbewahren(welt);
  const A = kunde(2);
  const B = kunde(6);
  const C = kunde(8);
  const bestand = {};
  for (const tenantId of [A, B]) {
    const alt = await jetztBeendeterAnruf(welt, tenantId);
    const jung = await laufenderAnruf(welt, tenantId, { beleg: true });
    await postfachAmAnruf(welt, jung);
    bestand[tenantId] = { alt, jung };
  }
  zeitVergeht(2 * TAG_MS);
  for (const tenantId of [A, B]) await welt.store.endCallRecord(bestand[tenantId].jung.id);
  zeitVergeht((AUFBEWAHREN_TAGE - 1) * TAG_MS);
  const frischC = await jetztBeendeterAnruf(welt, C, { beleg: true });
  const vorherC = await bestandVon(welt, C);

  const erster = await aufbewahren(welt);
  assert.deepEqual(
    geloescht(erster.ergebnis),
    { calls: 2, actionItems: 2, notifications: 2, resultEvidence: 2 },
    "je Kunde A und B: der Anruf von vor 31 Tagen, der erledigte Punkt und die Meldung von vor 31 Tagen und die Belege des Anrufs von vor 29 Tagen; einen Teil für Diagnose-Transkripte gibt es nicht",
  );
  for (const tenantId of [A, B])
    assert.deepEqual(
      await bestandVon(welt, tenantId),
      { anrufe: [bestand[tenantId].jung.id], punkte: 0, meldungen: 0, transkripte: 0, belege: 0 },
      `${tenantId}: nur der Anruf von vor 29 Tagen bleibt, ohne Belege`,
    );
  assert.deepEqual(await bestandVon(welt, C), vorherC, "C hat nur Frisches und verliert nichts");
  assert.deepEqual(vorherC.anrufe, [frischC.id]);
  assert.deepEqual(geloescht((await aufbewahren(welt)).ergebnis), nichtsGeloescht, "gleich danach ist nichts mehr abgelaufen");

  zeitVergeht(2 * TAG_MS);
  assert.deepEqual(
    geloescht((await aufbewahren(welt)).ergebnis),
    { ...nichtsGeloescht, calls: 2 },
    "zwei Tage später sind die Anrufe von A und B abgelaufen, die inzwischen 31 Tage alt sind",
  );
  for (const tenantId of [A, B]) assert.deepEqual((await bestandVon(welt, tenantId)).anrufe, [], `${tenantId}: kein Anruf mehr`);
  assert.deepEqual(await bestandVon(welt, C), vorherC, "C ist erst 2 Tage alt und bleibt");
});

test("Aufbewahrung: der Lauf löscht die 31 Tage alten Anrufe, Aufgaben und Meldungen von zwei der drei Kunden, auch wenn für keinen Kunden Arbeit vorgemerkt ist", async () => {
  steuereTestUhr({ art: "anhalten" });
  const welt = await datenbankMitKunden(3);
  for (const nr of [0, 2]) await postfachAmAnruf(welt, await jetztBeendeterAnruf(welt, kunde(nr)));
  zeitVergeht(31 * TAG_MS);
  const frisch = await jetztBeendeterAnruf(welt, kunde(1));
  await postfachAmAnruf(welt, frisch);
  await vormerkungenLeeren(welt);

  const { ergebnis } = await aufbewahren(welt);

  assert.deepEqual(geloescht(ergebnis), { calls: 2, actionItems: 2, notifications: 2, resultEvidence: 0 });
  const leer = { anrufe: [], punkte: 0, meldungen: 0, transkripte: 0, belege: 0 };
  assert.deepEqual(await bestandVon(welt, kunde(0)), leer, "Kunde 0: alles 31 Tage alt");
  assert.deepEqual(await bestandVon(welt, kunde(1)), { ...leer, anrufe: [frisch.id], punkte: 1, meldungen: 1 }, "Kunde 1: alles frisch");
  assert.deepEqual(await bestandVon(welt, kunde(2)), leer, "Kunde 2: alles 31 Tage alt");
});

test("Aufbewahrung: der Lauf entfernt die 8 Tage alten Belege von zwei der drei Kunden, auch wenn für keinen Kunden Arbeit vorgemerkt ist", async () => {
  steuereTestUhr({ art: "anhalten" });
  const welt = await datenbankMitKunden(3);
  for (const nr of [0, 2]) await jetztBeendeterAnruf(welt, kunde(nr), { beleg: true });
  zeitVergeht(8 * TAG_MS);
  await jetztBeendeterAnruf(welt, kunde(1), { beleg: true });
  await vormerkungenLeeren(welt);

  const { ergebnis } = await aufbewahren(welt);

  assert.deepEqual(geloescht(ergebnis), { calls: 0, actionItems: 0, notifications: 0, resultEvidence: 2 });
  assert.equal((await bestandVon(welt, kunde(0))).belege, 0, "Kunde 0: Beleg 8 Tage alt");
  assert.equal((await bestandVon(welt, kunde(1))).belege, 1, "Kunde 1: Beleg frisch");
  assert.equal((await bestandVon(welt, kunde(2))).belege, 0, "Kunde 2: Beleg 8 Tage alt");
});

test("Aufbewahrung: scheitert das Löschen der Anrufe bei einem Kunden, ist alles andere trotzdem gelöscht, der Lauf meldet den Fehler, und der nächste holt den Kunden nach", async (t) => {
  steuereTestUhr({ art: "anhalten" });
  const welt = await datenbankMitKunden(3);
  const anrufe = [];
  for (const nr of [0, 1, 2]) {
    anrufe.push(await jetztBeendeterAnruf(welt, kunde(nr)));
    await postfachAmAnruf(welt, anrufe[nr]);
  }
  zeitVergeht(31 * TAG_MS);
  const freigeben = await loeschenGesperrt(t, { welt, tabelle: "call", tenantId: kunde(1) });

  await assert.rejects(() => aufbewahren(welt), new RegExp(LOESCHSPERRE));
  const leer = { anrufe: [], punkte: 0, meldungen: 0, transkripte: 0, belege: 0 };
  assert.deepEqual(await bestandVon(welt, kunde(0)), leer, "Kunde 0 vor dem gescheiterten");
  assert.deepEqual(await bestandVon(welt, kunde(1)), { ...leer, anrufe: [anrufe[1].id] }, "Kunde 1 behält nur den Anruf, dessen Löschen scheitert");
  assert.deepEqual(await bestandVon(welt, kunde(2)), leer, "Kunde 2 nach dem gescheiterten");

  await freigeben();
  assert.deepEqual(geloescht((await aufbewahren(welt)).ergebnis), { calls: 1, actionItems: 0, notifications: 0, resultEvidence: 0 }, "nächster Lauf");
  assert.deepEqual(await bestandVon(welt, kunde(1)), leer, "Kunde 1 im nächsten Lauf");
});

test("Aufbewahrung: ist die Frist 0 oder kleiner, bleiben Anrufe, Punkte und Meldungen, Belege gelten ab jetzt, und eine spätere Frist löscht das Alte doch", async () => {
  steuereTestUhr({ art: "anhalten" });
  const welt = await datenbankMitKunden(WENIGE);
  await aufbewahren(welt);
  const A = kunde(3);
  const alt = await jetztBeendeterAnruf(welt, A);
  await postfachAmAnruf(welt, alt);
  zeitVergeht((AUFBEWAHREN_TAGE + 1) * TAG_MS - STUNDE_MS);
  const mitBeleg = await jetztBeendeterAnruf(welt, A, { beleg: true });
  zeitVergeht(STUNDE_MS);

  const abgeschaltet = await aufbewahren(welt, [0, -3]);
  assert.deepEqual(
    geloescht(abgeschaltet.ergebnis),
    { ...nichtsGeloescht, resultEvidence: 1 },
    "Frist 0 löscht keine Anrufe, Punkte und Meldungen, aber die Belege des Anrufs von vor 1 Stunde",
  );
  assert.deepEqual(await bestandVon(welt, A), { anrufe: [alt.id, mitBeleg.id].sort(), punkte: 1, meldungen: 1, transkripte: 0, belege: 0 });
  assert.deepEqual(geloescht((await aufbewahren(welt, [-1, BELEGE_TAGE])).ergebnis), nichtsGeloescht, "auch eine negative Frist löscht nichts");

  assert.deepEqual(
    geloescht((await aufbewahren(welt)).ergebnis),
    { ...nichtsGeloescht, calls: 1, actionItems: 1, notifications: 1 },
    "wird die Frist wieder eingeschaltet, löscht der Lauf den Anruf, den Punkt und die Meldung von vor 31 Tagen",
  );
  assert.deepEqual(await bestandVon(welt, A), { anrufe: [mitBeleg.id], punkte: 0, meldungen: 0, transkripte: 0, belege: 0 });
});

test("Aufbewahrung: keine Zeile wird vor ihrer Grenze gelöscht, auch nicht 1 ms davor, und an der Grenze wird sie beim nächsten Lauf gelöscht", async () => {
  steuereTestUhr({ art: "anhalten" });
  const welt = await datenbankMitKunden(WENIGE);
  await aufbewahren(welt);
  const A = kunde(4);
  const B = kunde(5);
  await jetztBeendeterAnruf(welt, A);
  zeitVergeht(2);
  const juenger = await jetztBeendeterAnruf(welt, A);
  await postfachAmAnruf(welt, juenger);
  const fremd = await jetztBeendeterAnruf(welt, B);
  await postfachAmAnruf(welt, fremd);
  zeitVergeht(AUFBEWAHREN_TAGE * TAG_MS - 1);

  assert.deepEqual(
    geloescht((await aufbewahren(welt)).ergebnis),
    { ...nichtsGeloescht, calls: 1 },
    "die Grenze liegt 1 ms nach dem älteren und 1 ms vor dem jüngeren Anruf",
  );
  assert.deepEqual(await bestandVon(welt, A), { anrufe: [juenger.id], punkte: 1, meldungen: 1, transkripte: 0, belege: 0 });
  assert.deepEqual(await bestandVon(welt, B), { anrufe: [fremd.id], punkte: 1, meldungen: 1, transkripte: 0, belege: 0 });

  zeitVergeht(1);
  assert.deepEqual(geloescht((await aufbewahren(welt)).ergebnis), nichtsGeloescht, "genau an der Grenze wird noch nichts gelöscht");
  assert.deepEqual(await bestandVon(welt, A), { anrufe: [juenger.id], punkte: 1, meldungen: 1, transkripte: 0, belege: 0 });

  zeitVergeht(1);
  assert.deepEqual(
    geloescht((await aufbewahren(welt)).ergebnis),
    { ...nichtsGeloescht, calls: 2, actionItems: 2, notifications: 2 },
    "1 ms nach der Grenze sind der jüngere Anruf von A und der gleich alte von B mit Punkt und Meldung weg",
  );
  assert.deepEqual(await bestandVon(welt, A), { anrufe: [], punkte: 0, meldungen: 0, transkripte: 0, belege: 0 });
  assert.deepEqual(await bestandVon(welt, B), { anrufe: [], punkte: 0, meldungen: 0, transkripte: 0, belege: 0 });
});

const transkripteAufraeumen = (welt) => imDienst(welt, () => speicher.transkripteAufraeumen());

async function beendeterAnrufMitTranskript(welt, tenantId) {
  const call = await laufenderAnruf(welt, tenantId);
  await welt.store.addTranscript(call.id, "agent", "Guten Tag, hier spricht ein KI-Assistent.");
  await welt.store.endCallRecord(call.id);
  return call;
}

async function welteMitFrischemTranskript(anzahl) {
  const welt = await datenbankMitKunden(anzahl);
  await bestandVomErstenKundenAufAlleKopieren(welt, (tenantId) => beendeterAnrufMitTranskript(welt, tenantId));
  return welt;
}

const transkriptZeilen = async (welt, nr) => (await bestandVon(welt, kunde(nr))).transkripte;

test("Transkript-Lauf: bei 10 und bei 200 Kunden mit je einem frisch beendeten Anruf, dessen Transkript noch nicht fällig ist, braucht der Lauf gleich viele Abfragen und löscht nichts", async () => {
  steuereTestUhr({ art: "anhalten" });
  const welten = await beideWelten(welteMitFrischemTranskript);
  await gleichVieleAbfragen(welten, transkripteAufraeumen, "Transkript-Lauf mit nicht fälligem Transkript");
  assert.equal(await transkriptZeilen(welten[1], VIELE - 1), 1, "das noch nicht fällige Transkript bleibt");
});

test("Transkript-Lauf: der Lauf löscht die Transkripte von zwei Kunden 24 Stunden und 1 Minute nach dem Anruf, das eines dritten nach 23 Stunden nicht, auch wenn für keinen Kunden Arbeit vorgemerkt ist", async () => {
  steuereTestUhr({ art: "anhalten" });
  const welt = await datenbankMitKunden(3);
  for (const nr of [0, 2]) await beendeterAnrufMitTranskript(welt, kunde(nr));
  zeitVergeht(STUNDE_MS + MINUTE_MS);
  await beendeterAnrufMitTranskript(welt, kunde(1));
  zeitVergeht(23 * STUNDE_MS);
  await vormerkungenLeeren(welt);

  await transkripteAufraeumen(welt);

  assert.equal(await transkriptZeilen(welt, 0), 0, "Kunde 0: Anruf vor 24 Stunden und 1 Minute beendet");
  assert.equal(await transkriptZeilen(welt, 1), 1, "Kunde 1: Anruf vor 23 Stunden beendet");
  assert.equal(await transkriptZeilen(welt, 2), 0, "Kunde 2: Anruf vor 24 Stunden und 1 Minute beendet");
});

test("Transkript-Lauf: scheitert das Löschen bei einem Kunden, sind die Transkripte der anderen trotzdem gelöscht, seines zählt als überfällig, und der nächste Lauf holt es nach", async (t) => {
  steuereTestUhr({ art: "anhalten" });
  const welt = await datenbankMitKunden(3);
  for (const nr of [0, 1, 2]) await beendeterAnrufMitTranskript(welt, kunde(nr));
  zeitVergeht(24 * STUNDE_MS + MINUTE_MS);
  const freigeben = await loeschenGesperrt(t, { welt, tabelle: "transcript_segment", tenantId: kunde(1) });

  assert.equal((await transkripteAufraeumen(welt)).ergebnis.ueberfaellig, 1, "nur das Transkript von Kunde 1 ist überfällig");
  assert.equal(await transkriptZeilen(welt, 0), 0, "Kunde 0 vor dem gescheiterten");
  assert.equal(await transkriptZeilen(welt, 1), 1, "Kunde 1, bei dem das Löschen scheitert");
  assert.equal(await transkriptZeilen(welt, 2), 0, "Kunde 2 nach dem gescheiterten");

  await freigeben();
  assert.equal((await transkripteAufraeumen(welt)).ergebnis.ueberfaellig, 0, "im nächsten Lauf ist nichts mehr überfällig");
  assert.equal(await transkriptZeilen(welt, 1), 0, "Kunde 1 im nächsten Lauf");
});

const FAELLIGE_ANRUFE = 500;
const WARTEN_AUF_VERBINDUNG_MS = 10_000;

const alleTranskriptZeilen = async (welt) => (await alsBetreiber(welt.db, "SELECT count(*)::int AS zahl FROM transcript_segment"))[0].zahl;

function speicherMitAusfall(welt, { nachGeloeschten }) {
  const datenbank = { stoerbar: true };
  const store = makePgStore({
    withClient: async (arbeit) => {
      if (datenbank.stoerbar && (await alleTranskriptZeilen(welt)) <= FAELLIGE_ANRUFE - nachGeloeschten) {
        zeitVergeht(WARTEN_AUF_VERBINDUNG_MS);
        throw new Error("timeout exceeded when trying to connect");
      }
      return arbeit({ query: (text, werte) => welt.db.query(text, werte), exec: (sql) => welt.db.exec(sql) });
    },
  });
  return { store, datenbankKommtZurueck: () => Object.assign(datenbank, { stoerbar: false }) };
}

test("Transkript-Lauf: fällt die Datenbank nach 3 von 500 fälligen Anrufen aus, wartet der Lauf nur einmal auf eine Verbindung, meldet 497 als überfällig, und der nächste Lauf löscht den Rest", async () => {
  steuereTestUhr({ art: "anhalten" });
  const welt = await welteMitFrischemTranskript(FAELLIGE_ANRUFE);
  zeitVergeht(24 * STUNDE_MS + MINUTE_MS);
  const { store, datenbankKommtZurueck } = speicherMitAusfall(welt, { nachGeloeschten: 3 });
  const beginn = jetztMs();

  assert.deepEqual(await store.transkripteAufraeumen(), { geloescht: 3, ueberfaellig: 497 }, "der Lauf mit dem Ausfall");
  assert.equal(jetztMs() - beginn, 10_000, "der Lauf endet nach einer vergeblichen Wartezeit von 10 s, statt sie für jeden Anruf zu wiederholen");

  datenbankKommtZurueck();
  assert.deepEqual(await store.transkripteAufraeumen(), { geloescht: 497, ueberfaellig: 0 }, "der nächste Lauf mit Datenbank");
  assert.equal(await alleTranskriptZeilen(welt), 0, "alle fälligen Transkripte sind gelöscht");
});

test("Transkript-Lauf: scheitert das Löschen bei 500 fälligen Anrufen, löscht derselbe Lauf das Transkript dahinter trotzdem und meldet 500 als überfällig", async (t) => {
  steuereTestUhr({ art: "anhalten" });
  const welt = await welteMitFrischemTranskript(501);
  zeitVergeht(24 * STUNDE_MS + MINUTE_MS);
  const [{ tenant_id: letzter }] = await alsBetreiber(welt.db, "SELECT tenant_id FROM call ORDER BY id DESC LIMIT 1");
  await loeschenGesperrt(t, { welt, tabelle: "transcript_segment", tenantId: letzter, vergleich: "<>" });

  const { ergebnis } = await transkripteAufraeumen(welt);

  assert.equal((await bestandVon(welt, letzter)).transkripte, 0, "das Transkript hinter den 500 gescheiterten ist gelöscht");
  assert.deepEqual(ergebnis, { geloescht: 1, ueberfaellig: 500 });
});
