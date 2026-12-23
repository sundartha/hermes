import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store.js";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const TENANT = "t_keine_kopie";
const SELECT_AUS_EINSTELLUNGEN_ODER_PROFIL = /^\s*SELECT\b[\s\S]*\bFROM\s+(settings|profile)\b/i;

function runnerFuer(db, vorQuery = () => {}) {
  const client = {
    query: async (text, params) => {
      vorQuery(text);
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  await speicher.drainFlushes();
  return speicher;
}

async function datenbankMitEinstellungenUndProfil() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(runnerFuer(db));
  await db.query(`INSERT INTO tenant (id, status, country) VALUES ($1, 'active', 'DE')`, [TENANT]);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [TENANT]);
  await db.query(
    `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
     VALUES ($1, 'Iris', 'Guten Tag', false, false, true, false, false)`,
    [TENANT],
  );
  await db.query(`INSERT INTO profile (tenant_id, data) VALUES ($1, $2)`, [TENANT, JSON.stringify({ allowConsult: true })]);
  return db;
}

test("Kriterium 5c: nach dem Start hält der Speicher keine Kopie von Einstellungen und Profilen, die Werte kommen trotzdem aus der Datenbank", async () => {
  const db = await datenbankMitEinstellungenUndProfil();

  const speicher = await instanz(runnerFuer(db));

  const zustand = speicher.load();
  assert.equal(Object.hasOwn(zustand, "settings"), false, `load() trägt noch eine Kopie der Einstellungen: ${Object.keys(zustand.settings ?? {}).join(", ")}`);
  assert.equal(Object.hasOwn(zustand, "profiles"), false, `load() trägt noch eine Kopie der Profile: ${Object.keys(zustand.profiles ?? {}).join(", ")}`);

  const bereiche = speicherBereiche(speicher);
  const kunde = await bereiche.mandant.kunde(TENANT);
  const profil = await bereiche.einstellungen.resolveProfile(TENANT);
  assert.equal(kunde.settings.agentName, "Iris");
  assert.equal(profil.allowConsult, true);
});

test("Kriterium 5c: während init() liest der Speicher weder Einstellungen noch Profile", async () => {
  const db = await datenbankMitEinstellungenUndProfil();
  const abfragen = [];

  await instanz(
    runnerFuer(db, (text) => {
      if (SELECT_AUS_EINSTELLUNGEN_ODER_PROFIL.test(text)) abfragen.push(text.replace(/\s+/g, " ").trim());
    }),
  );

  assert.deepEqual(abfragen, [], "Lesungen aus settings/profile beim Start");
});
