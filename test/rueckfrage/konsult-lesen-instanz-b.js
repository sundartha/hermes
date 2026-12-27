import pg from "pg";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { warteBis } from "../pg-helpers.js";
import { postgresAenderungen, seedeMandant, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";

export const ZEITGRENZE_MS = 240_000;
export const MANDANT = { id: "tenant_klg_0", sub: "sub-klg-0", e164: "+4930555000600" };
export const FREMDER = { id: "tenant_klg_1", sub: "sub-klg-1", e164: "+4930555000601" };
const UMGEBUNG = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
});
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at,
    elevenlabs_conversation_id, max_duration_s, answered_at)
  VALUES ($1, $2, $1 || '_token', 'outbound', 'active', (SELECT e164 FROM number WHERE tenant_id = $2), '+4915112340000', 'Test', now()::text,
    'conv_' || $1, 300, now()::text)`;

const OFFENE_ABFRAGEN_SQL = "SELECT count(*)::int AS anzahl FROM konsult_platz";

export const HALTEFRIST_MS = 22_000;
export const KEIN_EREIGNIS = Object.freeze({ event: "none", eventId: null, questions: [] });

export async function mitInstanzB(t, { anrufIds }, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(db.adresse).pathname;
  const verwaltung = new pg.Client({ connectionString: url.href });
  await verwaltung.connect();
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  const gestartet = [];
  let aenderungen;
  const starte = async () => {
    const instanz = await starteHermesAufEchtemPostgres(db.adresse, UMGEBUNG);
    gestartet.push(instanz);
    return instanz;
  };
  try {
    await (await starte()).stop();
    aenderungen = await postgresAenderungen(t, db.adresse);
    await seedeMandant(sql, MANDANT);
    await seedeMandant(sql, FREMDER);
    const b = await starte();
    for (const anrufId of anrufIds) await sql(ANRUF_SQL, [anrufId, MANDANT.id]);
    const langeAbfrage = async (instanz, anrufId) => {
      const antwort = await abrufMitFrist(`${instanz.localUrl}/api/calls/${anrufId}/consult`, {
        headers: { "X-Internal-Identity": MANDANT.sub },
      });
      return antwort.json();
    };
    const abfragenOffen = (anzahl) =>
      warteBis(
        t,
        { quellen: [aenderungen, b.ereignisse], kind: b.child, ausgabe: () => b.stdout },
        async () => (await sql(OFFENE_ABFRAGEN_SQL)).rows[0].anzahl === anzahl,
      );
    return await lauf({ sql, b, starte, langeAbfrage, abfragenOffen });
  } finally {
    await Promise.all(gestartet.map((instanz) => instanz.stop()));
    await aenderungen?.schliessen();
    await verwaltung.end();
  }
}
