import assert from "node:assert/strict";
import { test } from "node:test";

import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { pgliteAlsRolleOhneSuperuser, schemaMitStartdatenAnlegen } = await import("../pg-helpers.js");

const NAMENSENDE = "_mandant_arbeit";
const ARTEN = ["anrufe", "aufbewahren", "belege", "diagnose", "ki_offen", "kosten", "nummer", "sprachminute", "vorspann"];
const NIE = -Infinity;
const BEGONNEN = "2026-12-01T09:00:00.000Z";
const E0 = "2026-12-01T09:30:00.000Z";
const E = "2026-12-01T10:00:00.000Z";
const SPAETER = "2026-12-01T11:00:00.000Z";
const VORSPANN_BIS = "2026-12-01T09:05:00.000Z";
const PUNKT_ANGELEGT = "2026-11-30T08:00:00.000Z";
const MELDUNG_UM = "2026-11-29T07:00:00.000Z";
const ms = (iso) => Date.parse(iso);
const NACHHOLEN_AB_MS = 2 * 60 * 1000;
const transkriptFaellig = (iso) => ms(iso) + NACHHOLEN_AB_MS;

const db = await pgliteAlsRolleOhneSuperuser();
await schemaMitStartdatenAnlegen(db);

async function imKontext(tenantId, text, werte = []) {
  await db.query("BEGIN");
  try {
    await db.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    const ergebnis = await db.query(text, werte);
    await db.query("COMMIT");
    return ergebnis;
  } catch (fehler) {
    await db.query("ROLLBACK");
    throw fehler;
  }
}

async function mandant(tenantId) {
  await imKontext(tenantId, "INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [tenantId]);
}

async function anrufAnlegen(tenantId, id, spalten = {}) {
  const werte = { id, tenant_id: tenantId, stream_token: `tok_${id}`, direction: "outbound", status: "active", started_at: BEGONNEN, ...spalten };
  const namen = Object.keys(werte);
  await imKontext(
    tenantId,
    `INSERT INTO call (${namen.join(", ")}) VALUES (${namen.map((_, index) => `$${index + 1}`).join(", ")})`,
    Object.values(werte),
  );
}

const zeileAnlegen = (tenantId, callId) =>
  imKontext(tenantId, "INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1, $2, 'caller', 'Hallo?', $3)", [callId, tenantId, SPAETER]);

const anrufBeenden = (tenantId, id, endeAt) =>
  imKontext(tenantId, "UPDATE call SET status = 'completed', ended_at = $2 WHERE id = $1", [id, endeAt]);

const ergebnisSetzen = (tenantId, id, ergebnis) =>
  imKontext(tenantId, "UPDATE call SET result = $2::jsonb WHERE id = $1", [id, JSON.stringify(ergebnis)]);

async function arbeit(tenantId) {
  const { rows } = await db.query(
    "SELECT art, (extract(epoch FROM ab) * 1000)::float8 AS ab FROM mandant_arbeit WHERE tenant_id = $1 ORDER BY art",
    [tenantId],
  );
  return Object.fromEntries(rows.map((zeile) => [zeile.art, zeile.ab]));
}

const vergessen = (tenantId) => db.query("DELETE FROM mandant_arbeit WHERE tenant_id = $1", [tenantId]);

test("Ein neu angelegter Anruf meldet beim Kunden sofort Arbeit für den Bericht und sonst nichts", async () => {
  await mandant("t_ma_neu");
  await anrufAnlegen("t_ma_neu", "c_ma_neu");
  assert.deepEqual(await arbeit("t_ma_neu"), { anrufe: NIE });
});

test("Ein beendeter Anruf meldet Kosten, Sprachminute und Aufbewahrung ab seinem Ende und den Abschluss des Transkripts 2 Minuten danach", async () => {
  await mandant("t_ma_ende");
  await anrufAnlegen("t_ma_ende", "c_ma_ende");
  await anrufBeenden("t_ma_ende", "c_ma_ende", E);
  assert.deepEqual(await arbeit("t_ma_ende"), {
    anrufe: NIE, aufbewahren: ms(E), kosten: ms(E), sprachminute: ms(E), transkript: transkriptFaellig(E),
  });
});

test("Ein schon beendet angelegter Anruf meldet Kosten, Sprachminute und Aufbewahrung ab seinem Ende und den Abschluss des Transkripts 2 Minuten danach", async () => {
  await mandant("t_ma_fertig");
  await anrufAnlegen("t_ma_fertig", "c_ma_fertig", { status: "completed", ended_at: E });
  assert.deepEqual(await arbeit("t_ma_fertig"), {
    anrufe: NIE, aufbewahren: ms(E), kosten: ms(E), sprachminute: ms(E), transkript: transkriptFaellig(E),
  });
});

test("Ein laufender Anruf meldet kein Löschen seines Transkripts, auch wenn schon Zeilen da sind", async () => {
  await mandant("t_ma_laeuft");
  await anrufAnlegen("t_ma_laeuft", "c_ma_laeuft");
  await zeileAnlegen("t_ma_laeuft", "c_ma_laeuft");
  assert.equal((await arbeit("t_ma_laeuft")).transkript, undefined);
});

test("Kommt nach dem Schliessen des Transkripts noch eine Zeile an, meldet sie sofort fällige Arbeit für das Löschen", async () => {
  await mandant("t_ma_spaet");
  await anrufAnlegen("t_ma_spaet", "c_ma_spaet");
  await anrufBeenden("t_ma_spaet", "c_ma_spaet", E);
  await imKontext("t_ma_spaet", "UPDATE call SET transcript_closed_at = $2 WHERE id = $1", ["c_ma_spaet", SPAETER]);
  await vergessen("t_ma_spaet");
  await zeileAnlegen("t_ma_spaet", "c_ma_spaet");
  assert.equal((await arbeit("t_ma_spaet")).transkript, NIE);
});

test("Endet ein zweiter Anruf früher, gilt für den Abschluss des Transkripts seine Frist", async () => {
  await mandant("t_ma_zwei_transkript");
  await anrufAnlegen("t_ma_zwei_transkript", "c_ma_zt_a");
  await anrufAnlegen("t_ma_zwei_transkript", "c_ma_zt_b");
  await anrufBeenden("t_ma_zwei_transkript", "c_ma_zt_a", E);
  await anrufBeenden("t_ma_zwei_transkript", "c_ma_zt_b", E0);
  assert.equal((await arbeit("t_ma_zwei_transkript")).transkript, transkriptFaellig(E0));
});

test("Endet ein zweiter Anruf früher, gilt sein Ende, endet er später, bleibt das frühere", async () => {
  await mandant("t_ma_zwei");
  await anrufAnlegen("t_ma_zwei", "c_ma_zwei_a");
  await anrufAnlegen("t_ma_zwei", "c_ma_zwei_b");
  await anrufAnlegen("t_ma_zwei", "c_ma_zwei_c");
  await anrufBeenden("t_ma_zwei", "c_ma_zwei_a", E);
  await anrufBeenden("t_ma_zwei", "c_ma_zwei_b", E0);
  const frueher = await arbeit("t_ma_zwei");
  for (const art of ["kosten", "sprachminute", "aufbewahren"]) assert.equal(frueher[art], ms(E0), `${art} nach dem früheren Ende`);

  await anrufBeenden("t_ma_zwei", "c_ma_zwei_c", SPAETER);
  const spaeter = await arbeit("t_ma_zwei");
  for (const art of ["kosten", "sprachminute", "aufbewahren"]) assert.equal(spaeter[art], ms(E0), `${art} nach dem späteren Ende`);
});

test("#8555 K6.3: Ein beendeter Anruf mit gesetzter Spalte diagnostic meldet keine Arbeit für ein Löschen der Diagnose", async () => {
  await mandant("t_ma_diag");
  await anrufAnlegen("t_ma_diag", "c_ma_diag", { diagnostic: true });
  await anrufBeenden("t_ma_diag", "c_ma_diag", E);
  assert.deepEqual(await arbeit("t_ma_diag"), {
    anrufe: NIE, aufbewahren: ms(E), kosten: ms(E), sprachminute: ms(E), transkript: transkriptFaellig(E),
  }, "wie jeder andere beendete Anruf, ohne Art diagnose");
});

test("Kommen nach dem Ende Belege ins Ergebnis, meldet der Anruf Arbeit für die Belege ab seinem Ende", async () => {
  await mandant("t_ma_beleg");
  await anrufAnlegen("t_ma_beleg", "c_ma_beleg");
  await anrufBeenden("t_ma_beleg", "c_ma_beleg", E);
  assert.equal((await arbeit("t_ma_beleg")).belege, undefined, "ohne Belege gibt es nichts zu löschen");
  await vergessen("t_ma_beleg");

  await ergebnisSetzen("t_ma_beleg", "c_ma_beleg", { evidence: { quelle: "Rückruf" } });
  assert.deepEqual(await arbeit("t_ma_beleg"), { belege: ms(E) });
});

test("Ein beendeter Anruf, der schon Belege hat, meldet Arbeit für die Belege ab seinem Ende", async () => {
  await mandant("t_ma_beleg_vorher");
  await anrufAnlegen("t_ma_beleg_vorher", "c_ma_beleg_vorher", { result: JSON.stringify({ evidence: { quelle: "Rückruf" } }) });
  await anrufBeenden("t_ma_beleg_vorher", "c_ma_beleg_vorher", E);
  assert.equal((await arbeit("t_ma_beleg_vorher")).belege, ms(E));
});

test("Ein neues Ergebnis ohne Belege an einem beendeten Anruf meldet nichts", async () => {
  await mandant("t_ma_ergebnis");
  await anrufAnlegen("t_ma_ergebnis", "c_ma_ergebnis");
  await anrufBeenden("t_ma_ergebnis", "c_ma_ergebnis", E);
  await vergessen("t_ma_ergebnis");
  await ergebnisSetzen("t_ma_ergebnis", "c_ma_ergebnis", { zusammenfassung: "Termin steht" });
  assert.deepEqual(await arbeit("t_ma_ergebnis"), {});
});

test("Eine Vorspann-Zeile meldet Arbeit fürs Aufräumen ab ihrem Ablauf", async () => {
  await mandant("t_ma_vorspann");
  await imKontext(
    "t_ma_vorspann",
    "INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at) VALUES ('c_ma_vorspann', $1, 'tok_ma_vorspann', 'Hallo', $2)",
    ["t_ma_vorspann", VORSPANN_BIS],
  );
  assert.deepEqual(await arbeit("t_ma_vorspann"), { vorspann: ms(VORSPANN_BIS) });
});

test("Marken während des Anrufs melden keine Vorspann-Arbeit, erst ein neuer Ablauf meldet sie", async () => {
  await mandant("t_ma_vorspann_marke");
  await imKontext(
    "t_ma_vorspann_marke",
    "INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at) VALUES ('c_ma_vorspann_marke', $1, 'tok_ma_vorspann_marke', 'Hallo', $2)",
    ["t_ma_vorspann_marke", VORSPANN_BIS],
  );
  await vergessen("t_ma_vorspann_marke");

  await imKontext("t_ma_vorspann_marke", "UPDATE vorspann_zustand SET abgehoben = true WHERE call_id = 'c_ma_vorspann_marke'");
  await imKontext(
    "t_ma_vorspann_marke",
    "UPDATE vorspann_zustand SET stand = stand || jsonb_build_object('offenlegung', 1::bigint) WHERE call_id = 'c_ma_vorspann_marke'",
  );
  assert.deepEqual(await arbeit("t_ma_vorspann_marke"), {}, "abheben und Marken setzen ändern den Ablauf nicht");

  await imKontext("t_ma_vorspann_marke", "UPDATE vorspann_zustand SET expires_at = $1 WHERE call_id = 'c_ma_vorspann_marke'", [SPAETER]);
  assert.deepEqual(await arbeit("t_ma_vorspann_marke"), { vorspann: ms(SPAETER) });
});

test("Ein offener KI-Kostenvermerk meldet sofort Arbeit für die KI-Kosten", async () => {
  await mandant("t_ma_ki");
  await anrufAnlegen("t_ma_ki", "c_ma_ki");
  await vergessen("t_ma_ki");
  await imKontext(
    "t_ma_ki",
    `INSERT INTO anruf_ki_offen (id, tenant_id, call_id, zweck, modell, eingabe_tokens, cache_schreib_tokens, cache_lese_tokens, ausgabe_tokens, grund)
     VALUES ('ki_ma_1', $1, 'c_ma_ki', 'zusammenfassung', 'modell', 10, 0, 0, 5, 'preis')`,
    ["t_ma_ki"],
  );
  assert.deepEqual(await arbeit("t_ma_ki"), { ki_offen: NIE });
});

test("Eine neue Nummer meldet sofort Arbeit für die Startprüfung", async () => {
  await mandant("t_ma_nummer");
  await imKontext("t_ma_nummer", "INSERT INTO number (id, tenant_id, provider, status, e164) VALUES ('n_ma_1', $1, 'telnyx', 'active', '+4930123456')", ["t_ma_nummer"]);
  assert.deepEqual(await arbeit("t_ma_nummer"), { nummer: NIE });
});

test("Ein offener Aktionspunkt meldet Aufbewahrung ab seiner Anlage, und Abhaken ändert daran nichts", async () => {
  await mandant("t_ma_punkt");
  await imKontext(
    "t_ma_punkt",
    "INSERT INTO action_item (id, tenant_id, text, type, done, created_at) VALUES ('ai_ma_1', $1, 'Rückruf', 'todo', false, $2)",
    ["t_ma_punkt", PUNKT_ANGELEGT],
  );
  assert.deepEqual(await arbeit("t_ma_punkt"), { aufbewahren: ms(PUNKT_ANGELEGT) }, "auch ein offener Punkt läuft ab");
  await imKontext("t_ma_punkt", "UPDATE action_item SET done = true WHERE id = 'ai_ma_1'");
  assert.deepEqual(await arbeit("t_ma_punkt"), { aufbewahren: ms(PUNKT_ANGELEGT) });
});

test("Ein schon erledigt angelegter Aktionspunkt meldet Aufbewahrung ab seiner Anlage", async () => {
  await mandant("t_ma_punkt_fertig");
  await imKontext(
    "t_ma_punkt_fertig",
    "INSERT INTO action_item (id, tenant_id, text, type, done, created_at) VALUES ('ai_ma_2', $1, 'Rückruf', 'todo', true, $2)",
    ["t_ma_punkt_fertig", PUNKT_ANGELEGT],
  );
  assert.deepEqual(await arbeit("t_ma_punkt_fertig"), { aufbewahren: ms(PUNKT_ANGELEGT) });
});

test("Eine Meldung meldet Aufbewahrung ab ihrem Zeitpunkt", async () => {
  await mandant("t_ma_meldung");
  await imKontext(
    "t_ma_meldung",
    "INSERT INTO notification (id, tenant_id, title, body, at) VALUES ('no_ma_1', $1, 'Titel', 'Text', $2)",
    ["t_ma_meldung", MELDUNG_UM],
  );
  assert.deepEqual(await arbeit("t_ma_meldung"), { aufbewahren: ms(MELDUNG_UM) });
});

test("Ein Ende mit unlesbarer Zeit meldet sofort fällige Arbeit, damit sie nicht liegen bleibt", async () => {
  await mandant("t_ma_kaputt");
  await anrufAnlegen("t_ma_kaputt", "c_ma_kaputt", { diagnostic: true });
  await anrufBeenden("t_ma_kaputt", "c_ma_kaputt", "kaputt");
  const gemeldet = await arbeit("t_ma_kaputt");
  for (const art of ["kosten", "sprachminute", "aufbewahren", "transkript"]) assert.equal(gemeldet[art], NIE, art);
  assert.equal(gemeldet.diagnose, undefined, "eine Art diagnose gibt es nicht mehr");
});

test("Ohne Kundenkontext sieht man die Arbeit aller Kunden, aber weiter keine Anrufe", async () => {
  await mandant("t_ma_sicht_a");
  await mandant("t_ma_sicht_b");
  await anrufAnlegen("t_ma_sicht_a", "c_ma_sicht_a");
  await anrufAnlegen("t_ma_sicht_b", "c_ma_sicht_b");
  await db.query("SELECT set_config('app.current_tenant', '', false)");

  const { rows } = await db.query("SELECT tenant_id FROM mandant_arbeit WHERE art = 'anrufe' AND tenant_id LIKE 't_ma_sicht_%' ORDER BY tenant_id");
  assert.deepEqual(rows.map((zeile) => zeile.tenant_id), ["t_ma_sicht_a", "t_ma_sicht_b"]);
  const { rows: [anrufe] } = await db.query("SELECT count(*)::int AS anzahl FROM call");
  assert.equal(anrufe.anzahl, 0, "Anrufe bleiben ohne Kundenkontext unsichtbar");
});

test("Läuft die Migration auf einem Bestand, hat jeder Kunde für jede Art sofort fällige Arbeit", async () => {
  const bestand = ["t_ma_bestand_1", "t_ma_bestand_2", "t_ma_bestand_3"];
  for (const id of bestand) await mandant(id);
  await anrufAnlegen("t_ma_bestand_1", "c_ma_bestand_1", { status: "completed", ended_at: E });

  const { rows: eigene } = await db.query("SELECT name FROM schema_migrations WHERE right(name, length($1)) = $1", [NAMENSENDE]);
  assert.equal(eigene.length, 1, `erwartet: genau eine Migration mit dem Namen <zeitpunkt>${NAMENSENDE}`);
  await db.query("DELETE FROM mandant_arbeit");
  await db.query("DELETE FROM schema_migrations WHERE name = $1", [eigene[0].name]);
  await schemaMitStartdatenAnlegen(db);

  const alleSofort = Object.fromEntries(ARTEN.map((art) => [art, NIE]));
  for (const id of bestand) assert.deepEqual(await arbeit(id), alleSofort, id);
});

const DIAGNOSE_STREICHEN = "_diagnose_streichen";

test("#8555 K6.3: Die Migration <zeitpunkt>_diagnose_streichen löscht vorgemerkte Arbeit der Art diagnose bei jedem Kunden und lässt die übrige stehen", async () => {
  await mandant("t_ma_diag_rest_a");
  await mandant("t_ma_diag_rest_b");
  for (const id of ["t_ma_diag_rest_a", "t_ma_diag_rest_b"]) {
    await db.query("INSERT INTO mandant_arbeit (art, tenant_id, ab) VALUES ('diagnose', $1, $2), ('belege', $1, $2) ON CONFLICT (art, tenant_id) DO UPDATE SET ab = EXCLUDED.ab", [id, E]);
  }

  const { rows: eigene } = await db.query("SELECT name FROM schema_migrations WHERE right(name, length($1)) = $1", [DIAGNOSE_STREICHEN]);
  assert.equal(eigene.length, 1, `erwartet: genau eine Migration mit dem Namen <zeitpunkt>${DIAGNOSE_STREICHEN}`);
  await db.query("DELETE FROM schema_migrations WHERE name = $1", [eigene[0].name]);
  await schemaMitStartdatenAnlegen(db);

  const { rows } = await db.query("SELECT count(*)::int AS anzahl FROM mandant_arbeit WHERE art = 'diagnose'");
  assert.equal(rows[0].anzahl, 0, "keine Arbeit der Art diagnose bleibt stehen");
  for (const id of ["t_ma_diag_rest_a", "t_ma_diag_rest_b"]) assert.equal((await arbeit(id)).belege, ms(E), `${id}: die übrige Arbeit bleibt`);
});
