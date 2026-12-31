import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  anrufeSql,
  gibDatenbankFrei,
  mitHermesAufPostgres,
  neueAnrufe,
  postgresVorhanden,
  sperreDatenbank,
} from "./hermes-mit-postgres.js";

const SPEICHERDATEI = "store.json";

function keineSpeicherdatei(srv) {
  assert.equal(fs.existsSync(path.join(srv.dataDir, SPEICHERDATEI)), false, "im Datenordner entsteht keine store.json");
}

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;

async function mitBekanntemAnrufOhneDatenbank(t, lauf) {
  const anrufe = neueAnrufe();
  await mitHermesAufPostgres(
    t,
    { env: { MAX_CALLS_PER_HOUR: "1" }, aenderungen: true },
    async ({ srv, anbieter, db, sql, aenderungen }) => {
      assert.equal((await anrufe.rufeAn(srv)).status, HTTP_OK);
      await anrufeSql(sql, 1, { t, aenderungen });
      assert.equal(anbieter.starts().length, 1);
      await sperreDatenbank(sql, db);
      try {
        await lauf({ srv, anbieter, sql, anrufe, aenderungen });
      } finally {
        await gibDatenbankFrei(db);
      }
      keineSpeicherdatei(srv);
    },
  );
}

test("PG-OHNE-DB-LIMIT: bei gesperrter Datenbank wird der Anruf ueber dem Stundenlimit nicht gestartet", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitBekanntemAnrufOhneDatenbank(t, async ({ srv, anbieter, sql, anrufe, aenderungen }) => {
    const res = await anrufe.rufeAn(srv);
    assert.notEqual(res.status, HTTP_OK);
    assert.equal(anbieter.starts().length, 1, "die Attrappe zaehlt keinen neuen Start");
    assert.equal((await anrufeSql(sql, 1, { t, aenderungen })).length, 1);
  });
});
