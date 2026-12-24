import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { BASIS_ENV, HTTP_FORBIDDEN, HTTP_OK, HTTP_PAYMENT_REQUIRED, HTTP_TOO_MANY, abgelehnt, aufbau, rufe } from "../helpers/ausgehende-sperren.js";
import { ensureOwnerNumber } from "../helpers.js";
import { altbestandAnlegen } from "./altbestand-auf-postgres.js";

const ZEITGRENZE_MS = 240_000;
const MIGRATION = "_alte_abrechnungstabellen_loeschen";
const ALTE_TABELLEN = ["budget_reservierung", "cost_cross_check", "tenant_budget"];
const SERVICENUMMER = "+4918012345678";
const ZWEITES_ZIEL = "+4915112340001";

const TABELLEN_WIE_VORHER = [
  { text: `CREATE TABLE IF NOT EXISTS tenant_budget (tenant_id TEXT PRIMARY KEY REFERENCES tenant(id) ON DELETE CASCADE,
      budget_cents BIGINT NOT NULL, hard_cap_cents BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())` },
  { text: `CREATE TABLE IF NOT EXISTS budget_reservierung (call_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
      cents BIGINT NOT NULL, angelegt_um TIMESTAMPTZ NOT NULL DEFAULT now(), ablauf_um TIMESTAMPTZ NOT NULL)` },
  { text: "CREATE TABLE IF NOT EXISTS cost_cross_check (id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1), last_checked_month_key TEXT)" },
];
const ZEILEN_WIE_VORHER = [
  { text: "INSERT INTO tenant_budget (tenant_id, budget_cents, hard_cap_cents) SELECT id, 400, 500 FROM tenant" },
  { text: "INSERT INTO budget_reservierung (call_id, tenant_id, cents, ablauf_um) SELECT 'call_alt_' || id, id, 60, now() + interval '1 hour' FROM tenant" },
  { text: "INSERT INTO cost_cross_check (id, last_checked_month_key) VALUES (1, '2026-11')" },
  { text: "UPDATE tenant SET abo_zustand = 'zahlung_offen' WHERE id = 't-offen'" },
  { text: "DELETE FROM schema_migrations WHERE right(name, length($1)) = $1", werte: [MIGRATION] },
];
const VORHANDENE_TABELLEN_SQL = `SELECT table_name FROM information_schema.tables
  WHERE table_schema = 'public' AND table_name = ANY($1::text[]) ORDER BY table_name`;
const ANRUFE_SQL = "SELECT tenant_id, count(*)::int AS anzahl FROM call GROUP BY tenant_id ORDER BY tenant_id";

const KUNDEN = [
  { name: "frei", tenant: kontingentSaat() },
  { name: "ohnekyc", tenant: { kycLevel: "none", ...kontingentSaat() } },
  { name: "gesperrt", tenant: { status: "suspended", ...kontingentSaat() } },
  { name: "offen", tenant: kontingentSaat() },
  { name: "ohneminuten" },
  { name: "stundenlimit", tenant: kontingentSaat() },
];
const ABGELEHNTE_ANRUFE = [
  ["ohnekyc", {}, [HTTP_FORBIDDEN, "kyc"]],
  ["gesperrt", {}, [HTTP_FORBIDDEN, "abo"]],
  ["offen", {}, [HTTP_FORBIDDEN, "abo"]],
  ["ohneminuten", {}, [HTTP_PAYMENT_REQUIRED, "minutes"]],
  ["frei", { to: SERVICENUMMER }, [HTTP_FORBIDDEN, "denylist"]],
  ["stundenlimit", { to: ZWEITES_ZIEL }, [HTTP_TOO_MANY, "stundenlimit"]],
];

test(
  "Hermes startet mit gefüllten alten Abrechnungstabellen und löscht sie, ausgehende Anrufe starten danach mit denselben Sperren",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const seed = ensureOwnerNumber(aufbau(KUNDEN, { profile: { stundenlimit: { maxCallsPerHour: 1 } } }));
    const db = await altbestandAnlegen(t, { seed, alsHermes: TABELLEN_WIE_VORHER, alsVerwaltung: ZEILEN_WIE_VORHER });
    if (!db) return;
    const srv = await starteHermesAufEchtemPostgres(db.adresse, {
      ...BASIS_ENV,
      ...vorspannMandantenUmgebung(seed.tenants.map(({ id }) => id)),
      SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
    });
    t.after(() => srv.stop());
    const lesen = (sql, werte) => mitVerbindung(db.verwaltung, async (verwaltung) => (await verwaltung.query(sql, werte)).rows);

    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, HTTP_OK, "/healthz antwortet mit 200");
    const vorhanden = await lesen(VORHANDENE_TABELLEN_SQL, [ALTE_TABELLEN]);
    assert.deepEqual(vorhanden.map((zeile) => zeile.table_name), [], "der Start löscht die alten Abrechnungstabellen samt Zeilen");

    for (const name of ["frei", "stundenlimit"]) {
      const antwort = await rufe(srv, name);
      assert.equal(antwort.status, HTTP_OK, `${name}: ein freigeschalteter Kunde kann anrufen: ${JSON.stringify(antwort.body)}`);
    }
    for (const [name, koerper, [status, grund]] of ABGELEHNTE_ANRUFE) abgelehnt(await rufe(srv, name, koerper), [status, grund], grund);
    assert.deepEqual(
      await lesen(ANRUFE_SQL),
      [{ tenant_id: "t-frei", anzahl: 1 }, { tenant_id: "t-stundenlimit", anzahl: 1 }],
      "nur die beiden erlaubten Anrufe sind entstanden",
    );
  },
);
