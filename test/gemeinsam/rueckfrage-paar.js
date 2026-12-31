import pg from "pg";

import { adminAdresse, postgresAenderungen, seedeMandant, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { uhrAnhalten } from "../helpers/test-uhr.js";
import { warteBis } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { gemeinsameAbfragenMelden } from "./gemeinsame-abfrage-gemeldet.js";
import { sperrAenderungen } from "./sperr-aenderungen.js";
import { echteDatenbankMitRolle, verwaltungArbeitetFuer } from "./test-rolle.js";

export const KUNDE = Object.freeze({ id: "tenant_paar_0", sub: "sub-paar-0", e164: "+4930555000700" });
export const FREMDER = Object.freeze({ id: "tenant_paar_1", sub: "sub-paar-1", e164: "+4930555000701" });
export const FRAGE = "Darf ich zusagen?";

const WERKZEUG_TOKEN = "el-tool-token-paar-testgeheim";
const UMGEBUNG = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: WERKZEUG_TOKEN,
});
const VOR_DEM_ANHALTEN_DER_UHR = "(now() - interval '10 minutes')::text";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at,
    elevenlabs_conversation_id, max_duration_s, answered_at)
  VALUES ($1, $2, $1 || '_token', 'outbound', 'active', (SELECT e164 FROM number WHERE tenant_id = $2), '+4915112340000', 'Test',
    ${VOR_DEM_ANHALTEN_DER_UHR}, 'conv_' || $1, 3600, ${VOR_DEM_ANHALTEN_DER_UHR})`;
const RUECKFRAGEN_SQL = "SELECT coalesce(consults, '[]'::jsonb) AS consults FROM call WHERE id = $1";
const BEENDEN_SQL = "UPDATE call SET status = 'completed' WHERE id = $1";

function abrufe(callId) {
  const zurueckfragen = (instanz, kopf = { "X-Internal-Identity": KUNDE.sub }) =>
    abrufMitFrist(`${instanz.localUrl}/api/calls/${callId}/consult`, { headers: kopf });
  const antworten = (instanz, koerper) =>
    abrufMitFrist(`${instanz.localUrl}/api/calls/${callId}/consult/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Identity": KUNDE.sub },
      body: JSON.stringify(koerper),
    });
  return {
    abrufen: zurueckfragen,
    abgerufen: async (instanz) => (await zurueckfragen(instanz)).json(),
    antworte: (instanz, eventId) => antworten(instanz, { event_id: eventId, status: "final", answers: ["Ja"] }),
    quittiere: (instanz, eventId) => antworten(instanz, { event_id: eventId, status: "working" }),
    agentFragt: async (instanz) => {
      const antwort = await abrufMitFrist(`${instanz.localUrl}/webhooks/elevenlabs/consult`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-hermes-tool-token": WERKZEUG_TOKEN },
        body: JSON.stringify({ conversation_id: `conv_${callId}`, question: FRAGE }),
      });
      return antwort.json();
    },
  };
}

export async function mitRueckfragePaar(t, { env = {} }, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const sql = (text, werte) => verwaltung.query(text, werte);
  const gestartet = [];
  const starte = async () => {
    const instanz = await starteHermesAufEchtemPostgres(db.adresse, { ...UMGEBUNG, ...env });
    gestartet.push(instanz);
    return instanz;
  };
  try {
    const a = await starte();
    const b = await starte();
    const aenderungen = await postgresAenderungen(t, db.adresse);
    const sperren = await sperrAenderungen(t, db.adresse);
    const { bisGewartetWird } = await gemeinsameAbfragenMelden(verwaltung);
    await seedeMandant(sql, KUNDE);
    await seedeMandant(sql, FREMDER);
    await verwaltungArbeitetFuer(sql, KUNDE.id);
    await uhrAnhalten(a);
    await uhrAnhalten(b);

    const rueckfragen = async (callId) => (await sql(RUECKFRAGEN_SQL, [callId])).rows[0].consults;
    const mitAnruf = async (fall, callId, pruefe) => {
      await sql(ANRUF_SQL, [callId, KUNDE.id]);
      const rueckfrageBis = (genug) =>
        warteBis(fall, { quellen: [aenderungen] }, async () => {
          const [rueckfrage] = await rueckfragen(callId);
          return rueckfrage && genug(rueckfrage) ? rueckfrage : false;
        });
      const anruf = {
        id: callId,
        ...abrufe(callId),
        beende: () => sql(BEENDEN_SQL, [callId]),
        rueckfrage: async () => (await rueckfragen(callId))[0],
        gestellteRueckfrage: () => rueckfrageBis(() => true),
        geschlosseneRueckfrage: () => rueckfrageBis(({ status }) => status !== "open"),
        bisGewartetWird: (instanz, abrufen) => bisGewartetWird(fall, { instanz, anrufId: callId }, abrufen),
      };
      try {
        await pruefe(anruf);
      } finally {
        await anruf.beende();
      }
    };
    await lauf({ a, b, sql, sperren, mitAnruf });
  } finally {
    await Promise.all(gestartet.map((instanz) => instanz.stop()));
    await verwaltung.end();
  }
}
