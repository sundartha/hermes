import assert from "node:assert/strict";
import { test } from "node:test";

import { testdatenbankAlsRolleOhneSuperuser, schemaErneutAnwenden } from "../pg-helpers.js";

const REGEL_VERLETZT = "42501";
const KUNDEN = ["kunde-a", "kunde-b"];
const SPAETER = "'2099-01-01T00:00:00Z'";

const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at)
  VALUES ($1, $2, 'token-' || $1, 'outbound', 'completed', '2026-12-30T09:00:00Z', '2026-12-30T09:05:00Z')`;

const ZEILE_ANLEGEN = {
  anruf_frist: `INSERT INTO anruf_frist (call_id, art, tenant_id, faellig_um) VALUES ($1, 'abfrage', $2, ${SPAETER})`,
  leitung_auflegen: `INSERT INTO leitung_auflegen (leitung, weg, call_id, tenant_id, faellig_um) VALUES ($1, 'callControl', $1, $2, ${SPAETER})`,
  kundenmail: `INSERT INTO kundenmail (abo_kennung, anlass, thema, tenant_id, sprache, vertragsschluss_at, angelegt_at, zustellung_ab)
    VALUES ($1, 'willkommen', 'willkommen', $2, 'de', ${SPAETER}, ${SPAETER}, ${SPAETER})`,
  zusammenfassung_uebersetzt: "INSERT INTO zusammenfassung_uebersetzt (call_id, sprache, tenant_id, text) VALUES ($1, 'de', $2, 'Termin am Donnerstag vereinbart.')",
  profile: "INSERT INTO profile (tenant_id, data) VALUES ($2, jsonb_build_object('firstName', $1::text))",
};
const TABELLEN = Object.keys(ZEILE_ANLEGEN);

const UEBERNEHMEN = {
  anruf_frist: "ON CONFLICT (call_id, art) DO UPDATE SET tenant_id = EXCLUDED.tenant_id",
  leitung_auflegen: "ON CONFLICT (leitung) DO UPDATE SET tenant_id = EXCLUDED.tenant_id",
  kundenmail: "ON CONFLICT (anlass, abo_kennung) DO UPDATE SET tenant_id = EXCLUDED.tenant_id",
  zusammenfassung_uebersetzt: "ON CONFLICT (call_id, sprache) DO UPDATE SET tenant_id = EXCLUDED.tenant_id",
};

const db = await testdatenbankAlsRolleOhneSuperuser();
await schemaErneutAnwenden(db);
for (const kunde of KUNDEN) {
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [kunde]);
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [kunde]);
  for (const anruf of [`anruf-${kunde}`, `zweiter-anruf-${kunde}`]) await db.query(ANRUF_SQL, [anruf, kunde]);
  for (const sql of Object.values(ZEILE_ANLEGEN)) await db.query(sql, [`anruf-${kunde}`, kunde]);
}
await db.query("RESET app.current_tenant");

async function versuche(kunde, sql, werte) {
  await db.query("BEGIN");
  if (kunde !== null) await db.query("SELECT set_config('app.current_tenant', $1, true)", [kunde]);
  const ergebnis = await db.query(sql, werte).then(({ rows }) => rows.map((zeile) => zeile.tenant_id), (fehler) => fehler.code);
  await db.query("ROLLBACK");
  return ergebnis;
}

async function jeTabelle(tabellen, versuch) {
  const ergebnisse = {};
  for (const tabelle of tabellen) ergebnisse[tabelle] = await versuch(tabelle);
  return ergebnisse;
}

const ueberall = (ergebnis, tabellen = TABELLEN) => Object.fromEntries(tabellen.map((tabelle) => [tabelle, ergebnis]));

test("Fragt Hermes ohne eingestellten Kunden, gibt die Datenbank keine Frist, Leitung, Kundenmail, Übersetzung und kein Profil heraus", async () => {
  assert.deepEqual(await jeTabelle(TABELLEN, (tabelle) => versuche(null, `SELECT tenant_id FROM ${tabelle}`)), ueberall([]));
});

test("Fragt Hermes für Kunde A ohne eigene Einschränkung, gibt die Datenbank nur die Zeilen von A heraus", async () => {
  assert.deepEqual(await jeTabelle(TABELLEN, (tabelle) => versuche("kunde-a", `SELECT tenant_id FROM ${tabelle}`)), ueberall(["kunde-a"]));
});

test("Legt Hermes für Kunde A eine Zeile an, die Kunde B gehören soll, lehnt die Datenbank ab", async () => {
  const ergebnisse = await jeTabelle(TABELLEN, (tabelle) => versuche("kunde-a", ZEILE_ANLEGEN[tabelle], ["zweiter-anruf-kunde-b", "kunde-b"]));
  assert.deepEqual(ergebnisse, ueberall(REGEL_VERLETZT));
});

test("Schreibt Hermes für Kunde A eine eigene Zeile auf einen anderen Kunden um, lehnt die Datenbank ab", async () => {
  const ergebnisse = await jeTabelle(TABELLEN, (tabelle) => versuche("kunde-a", `UPDATE ${tabelle} SET tenant_id = 'kunde-c' WHERE tenant_id = 'kunde-a'`));
  assert.deepEqual(ergebnisse, ueberall(REGEL_VERLETZT));
});

test("Ändert Hermes für Kunde A Zeilen von Kunde B, trifft die Datenbank keine", async () => {
  const ergebnisse = await jeTabelle(TABELLEN, (tabelle) => versuche("kunde-a", `UPDATE ${tabelle} SET tenant_id = tenant_id WHERE tenant_id = 'kunde-b' RETURNING tenant_id`));
  assert.deepEqual(ergebnisse, ueberall([]));
});

test("Löscht Hermes für Kunde A Zeilen von Kunde B, trifft die Datenbank keine", async () => {
  const ergebnisse = await jeTabelle(TABELLEN, (tabelle) => versuche("kunde-a", `DELETE FROM ${tabelle} WHERE tenant_id = 'kunde-b' RETURNING tenant_id`));
  assert.deepEqual(ergebnisse, ueberall([]));
});

test("Legt Hermes für Kunde A eine Zeile mit der Anruf-, Leitungs- oder Abo-Kennung von Kunde B an, übernimmt A dessen Zeile nicht", async () => {
  const tabellen = Object.keys(UEBERNEHMEN);
  const ergebnisse = await jeTabelle(tabellen, (tabelle) => versuche("kunde-a", `${ZEILE_ANLEGEN[tabelle]} ${UEBERNEHMEN[tabelle]}`, ["anruf-kunde-b", "kunde-a"]));
  assert.deepEqual(ergebnisse, ueberall(REGEL_VERLETZT, tabellen));
});

const VERLANGT_DEN_KUNDEN = "(tenant_id = current_setting('app.current_tenant'::text, true))";

const OFFEN_OHNE_GRUND_SQL = `SELECT c.relname AS tabelle FROM pg_class c
  LEFT JOIN LATERAL (
    SELECT count(*) AS anzahl,
           bool_and(coalesce(pg_get_expr(p.polqual, p.polrelid), $1) = $1 AND coalesce(pg_get_expr(p.polwithcheck, p.polrelid), $1) = $1) AS nur_eigene
      FROM pg_policy p WHERE p.polrelid = c.oid AND p.polroles <> ARRAY['hermes_system_leser'::regrole::oid]
  ) regeln ON true
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
    AND NOT (c.relrowsecurity AND c.relforcerowsecurity AND regeln.anzahl > 0 AND regeln.nur_eigene)
    AND coalesce(trim(obj_description(c.oid, 'pg_class')), '') = ''
  ORDER BY 1`;

test("Jede Tabelle zeigt nur die Zeilen des eingestellten Kunden oder nennt in ihrem Kommentar (COMMENT ON TABLE), warum sie offen ist", async () => {
  const { rows } = await db.query(OFFEN_OHNE_GRUND_SQL, [VERLANGT_DEN_KUNDEN]);
  assert.deepEqual(rows.map(({ tabelle }) => tabelle), []);
});
