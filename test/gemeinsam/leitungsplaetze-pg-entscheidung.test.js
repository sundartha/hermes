import assert from "node:assert/strict";
import pg from "pg";
import { execFile } from "node:child_process";
import test from "node:test";
import { promisify } from "node:util";

import { POSTGRES_VARIABLE } from "./postgres-datenbank.js";
import { pgStartUmgebung } from "./pg-start-umgebung.js";
import { echteDatenbankMitRolle, verwaltungArbeitetFuer } from "./test-rolle.js";
import { legeLaufendenAnrufAn } from "../anrufe/laufender-anruf.js";
import { postgresVorhanden, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";

const execFileAsync = promisify(execFile);
const ZEITGRENZE_MS = 120_000;
const ELEVENLABS_PLAETZE = 4;
const SPERRE_NEHMEN_SQL = "SELECT pg_advisory_lock(2665, 1)";
const SPERRE_GEBEN_SQL = "SELECT pg_advisory_unlock(2665, 1)";
const EINTRAG_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  VALUES ($1, 'elevenlabs', $2, now() + $3::interval)`;
const ABLAUF_SQL = "UPDATE leitungsplatz SET ablauf_um = now() - interval '1 minute'";
const ANFRAGE = Object.freeze({ tenantId: "tenant_pg_entscheidung", weg: "elevenlabs", hoechstzahlKunde: 2 });

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

const STORE_URL = new URL("../../src/store/eingang.ts", import.meta.url).href;
const ANRUFE_URL = new URL("../../src/anrufe/eingang.ts", import.meta.url).href;
const KIND_SKRIPT = `
const speicher = await import(${JSON.stringify(STORE_URL)});
const { anrufedaten } = await import(${JSON.stringify(ANRUFE_URL)});
await speicher.oeffneSpeicher();
const [aktion, anfrage] = [process.argv[1], JSON.parse(process.argv[2])];
const ergebnis = await anrufedaten.leitungsplaetze[aktion](anfrage);
process.stdout.write(JSON.stringify(ergebnis));
process.exit(0);
`;

async function mitHermesDatenbank(t, lauf) {
  const db = await echteDatenbankMitRolle(t);
  await (await starteHermesAufEchtemPostgres(db.adresse)).stop();
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const frage = async (aktion, anfrage) => {
    const { stdout } = await execFileAsync(
      process.execPath,
      ["--input-type=module", "-e", KIND_SKRIPT, aktion, JSON.stringify(anfrage)],
      { env: { ...process.env, ...pgStartUmgebung(db.adresse) } },
    );
    return JSON.parse(stdout);
  };
  try {
    return await lauf({ frage, sql: (text, parameter) => verwaltung.query(text, parameter) });
  } finally {
    await verwaltung.end();
  }
}

test("Ein Leitungsplatz auf echtem Postgres", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitHermesDatenbank(t, async ({ frage, sql }) => {
    const ohnePlaetze = () => sql("DELETE FROM leitungsplatz");

    await t.test("Volle ElevenLabs-Plaetze lehnen einen Anruf ab, abgelaufene zaehlen nicht", async () => {
      await ohnePlaetze();
      assert.equal(await frage("pruefenAusgehend", ANFRAGE), "frei");
      for (let index = 0; index < ELEVENLABS_PLAETZE; index += 1)
        await sql(EINTRAG_SQL, [`alt_${index}`, `tenant_alt_${index}`, "1 hour"]);
      assert.equal(await frage("pruefenAusgehend", ANFRAGE), "anbieter_voll");
      await sql(ABLAUF_SQL);
      assert.equal(await frage("pruefenAusgehend", ANFRAGE), "frei");
    });

    await t.test("Antwortet die Datenbank beim Belegen nicht, gilt der Anbieter als voll und kein Platz wird belegt", async () => {
      await ohnePlaetze();
      await verwaltungArbeitetFuer(sql, ANFRAGE.tenantId);
      await legeLaufendenAnrufAn(sql, { callId: "call_pg_entscheidung", tenantId: ANFRAGE.tenantId });
      await sql(SPERRE_NEHMEN_SQL);
      let ergebnis;
      try {
        ergebnis = await frage("belegenAusgehend", { ...ANFRAGE, callId: "call_pg_entscheidung" });
      } finally {
        await sql(SPERRE_GEBEN_SQL);
      }
      assert.deepEqual(ergebnis, { entscheidung: "anbieter_voll" });
      assert.equal((await sql("SELECT count(*)::int AS anzahl FROM leitungsplatz")).rows[0].anzahl, 0);
    });
  });
});
