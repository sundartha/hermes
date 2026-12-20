import assert from "node:assert/strict";
import pg from "pg";
import test from "node:test";

import { abrufMitFrist } from "./antwortfrist.mjs";
import { POSTGRES_VARIABLE } from "./echtes-postgres.js";
import { echteDatenbankMitRolle } from "./test-rolle.js";
import { postgresVorhanden, seedeMandant, starteAnAnbieter, starteAttrappeMitGespraechsende } from "../anrufe/hermes-mit-postgres.js";
import { EL_OUTBOUND_BOOT_ENV } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const ANRUF_FRIST_MS = 15_000;
const EINGESTELLTE_PLAETZE = 3;
const EINGESTELLTE_RESERVE = 1;
const AUSGEHENDE_PLAETZE = EINGESTELLTE_PLAETZE - EINGESTELLTE_RESERVE;
const ANRUFE_JE_MANDANT = 2;
const ZIEL_VORWAHL = "+49151123402";
const ZIEL_STELLEN = 3;
const MANDANTEN = [0, 1, 2].map((index) => ({
  id: `tenant_elp_pg_${index}`,
  sub: `sub-elp-pg-${index}`,
  e164: `+4930555000${400 + index}`,
}));
const EL_WEG = Object.freeze({
  ...EL_OUTBOUND_BOOT_ENV,
  ELEVENLABS_AGENT_ID: "agent_elp_pg",
  ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_elp_pg",
  ELEVENLABS_API_KEY: "el-elp-pg-schluessel",
  ELEVENLABS_INBOUND_TENANT_IDS: MANDANTEN.map((mandant) => mandant.id).join(","),
  ELEVENLABS_RESULT_POLL_MS: "60000",
  ELEVENLABS_PLAETZE: String(EINGESTELLTE_PLAETZE),
  ELEVENLABS_PLAETZE_RESERVE: String(EINGESTELLTE_RESERVE),
});
const ANRUFE_GEWAEHLT_SQL = "SELECT count(*)::int AS gesamt, count(call_control_id)::int AS gewaehlt FROM call";

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

async function mitZweiProzessen(t, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const anbieter = await starteAttrappeMitGespraechsende({ t });
  const gestartet = [];
  const starte = async () => {
    const instanz = await starteAnAnbieter({ ...db, t }, anbieter, EL_WEG);
    gestartet.push(instanz);
    return instanz;
  };
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  let aenderungen;
  try {
    await (await starte()).stop();
    for (const mandant of MANDANTEN) await seedeMandant(sql, mandant);
    const a = await starte();
    const b = await starte();
    aenderungen = a.aenderungen;
    return await lauf({ a, b, anbieter, sql, aenderungen });
  } finally {
    await Promise.all(gestartet.map((instanz) => instanz.stop()));
    await anbieter.schliessen();
    await aenderungen?.schliessen();
    await verwaltung.end();
  }
}

let zaehler = 0;
async function rufeAn(prozess, mandant) {
  zaehler += 1;
  const ziel = `${ZIEL_VORWAHL}${String(zaehler).padStart(ZIEL_STELLEN, "0")}`;
  const antwort = await abrufMitFrist(
    `${prozess.localUrl}/api/calls`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Identity": mandant.sub },
      body: JSON.stringify({ to: ziel, objective: `Auftrag ${ziel}`, opening_sentence: `Es geht um Folgendes: Auftrag ${ziel}.` }),
    },
    { wartezeitMs: ANRUF_FRIST_MS },
  );
  return { status: antwort.status, body: await antwort.json() };
}

test(
  "ElevenLabs-Plaetze aus der Einstellung: zwei Prozesse mit ELEVENLABS_PLAETZE=3 und Reserve 1 an derselben Datenbank, sechs gleichzeitige Starts ergeben genau 2 Wahlen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitZweiProzessen(t, async ({ a, b, anbieter, sql, aenderungen }) => {
      const versuche = MANDANTEN.flatMap((mandant, index) =>
        Array.from({ length: ANRUFE_JE_MANDANT }, (_, nummer) => rufeAn((index + nummer) % 2 === 0 ? a : b, mandant)),
      );
      const antworten = await Promise.all(versuche);
      const anzahl = MANDANTEN.length * ANRUFE_JE_MANDANT;
      assert.deepEqual(antworten.map((antwort) => [antwort.status, antwort.body.status]), Array(anzahl).fill([HTTP_OK, "dialing"]));
      const anrufe = await warteBis(t, { quellen: [aenderungen] }, async () => {
        const zeile = (await sql(ANRUFE_GEWAEHLT_SQL)).rows[0];
        return zeile.gesamt === anzahl && zeile;
      });
      assert.equal(anbieter.starts().length, AUSGEHENDE_PLAETZE, "ElevenLabs sieht ueber beide Prozesse genau 2 Starts");
      assert.deepEqual(anrufe, { gesamt: anzahl, gewaehlt: AUSGEHENDE_PLAETZE }, "die uebrigen Anrufe sind angelegt und nicht gewaehlt");
    });
  },
);
