import assert from "node:assert/strict";
import pg from "pg";
import test from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { postgresAenderungen, postgresVorhanden, seedeMandant, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const ABRUF_FRIST_MS = 40_000;
const MANDANT = { id: "tenant_kl_0", sub: "sub-kl-0", e164: "+4930555000500" };
const FREMDER = { id: "tenant_kl_1", sub: "sub-kl-1", e164: "+4930555000501" };
const WERKZEUG_TOKEN = "el-tool-token-kl-testgeheim";
const UMGEBUNG = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: WERKZEUG_TOKEN,
});
const ABFRAGE_MELDUNG = "[el-outbound] Ergebnisabruf fehlgeschlagen (call=call_kl_1)";
const SCHNELLER_TAKT = Object.freeze({ FRISTEN_TAKT_MS: "40" });
const FRAGE = "Darf ich zusagen?";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at,
    elevenlabs_conversation_id, max_duration_s, answered_at)
  VALUES ($1, $2, $1 || '_token', 'outbound', 'active', (SELECT e164 FROM number WHERE tenant_id = $2), '+4915112340000', 'Test', now()::text,
    'conv_' || $1, 300, now()::text)`;
const OFFENE_TRANSAKTIONEN_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> $1 AND state LIKE 'idle in transaction%'`;
const FRAGEN_SQL = "SELECT consults FROM call WHERE id = $1";
const BEENDEN_SQL = "UPDATE call SET status = 'completed' WHERE id = $1";
const ENDE_EREIGNIS = Object.freeze({ event: "done", eventId: null, questions: [] });
const KEIN_EREIGNIS = Object.freeze({ event: "none", eventId: null, questions: [] });
const HTTP_SERVER_ERROR = 500;
const MELDUNGSSPRACHE_SQL = `DO $$ BEGIN
  EXECUTE format('ALTER DATABASE %I SET lc_messages = ''C''', current_database());
END $$`;
const DB_FRIST_FEHLER = /canceling statement due to (lock|statement) timeout/;

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

async function mitInstanzen(t, { anrufId, mitA }, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  await verwaltung.query(MELDUNGSSPRACHE_SQL);
  const sperren = await sperrAenderungen(t, db.adresse);
  const gestartet = [];
  const starte = async (takt = {}) => {
    const instanz = await starteHermesAufEchtemPostgres(db.adresse, { ...UMGEBUNG, ...takt });
    gestartet.push(instanz);
    return instanz;
  };
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  const holeVon = (sub) => async (instanz, kennung = anrufId) =>
    abrufMitFrist(`${instanz.localUrl}/api/calls/${kennung}/consult`, {
      headers: { "X-Internal-Identity": sub },
    }, { wartezeitMs: ABRUF_FRIST_MS });
  const hole = async (instanz) => (await holeVon(MANDANT.sub)(instanz)).json();
  const holeRoh = holeVon(MANDANT.sub);
  const holeAlsFremder = holeVon(FREMDER.sub);
  const holeOhneMandant = async (instanz) =>
    abrufMitFrist(`${instanz.localUrl}/api/calls/${anrufId}/consult`, {}, { wartezeitMs: ABRUF_FRIST_MS });
  const offeneTransaktionen = async () => {
    const { rows } = await mitVerbindung(adminAdresse(db.adresse), (beobachter) =>
      beobachter.query(OFFENE_TRANSAKTIONEN_SQL, [verwaltung.processID]),
    );
    return rows[0].anzahl;
  };
  const keineOffenenTransaktionen = () =>
    warteBis(t, { quellen: [sperren] }, async () => Boolean(await sperren.lesen()) && (await offeneTransaktionen()) === 0);
  const offene = [];
  let aenderungen;
  const frageAuf = (instanz) => {
    const abbruch = new AbortController();
    offene.push(abbruch);
    return abrufMitFrist(`${instanz.localUrl}/webhooks/elevenlabs/consult`, {
      method: "POST",
      signal: abbruch.signal,
      headers: { "Content-Type": "application/json", "x-hermes-tool-token": WERKZEUG_TOKEN },
      body: JSON.stringify({ conversation_id: `conv_${anrufId}`, question: FRAGE }),
    }).catch(() => null);
  };
  try {
    await (await starte()).stop();
    aenderungen = await postgresAenderungen(t, db.adresse);
    await seedeMandant(sql, MANDANT);
    await seedeMandant(sql, FREMDER);
    const b = await starte(mitA ? {} : SCHNELLER_TAKT);
    await sql(ANRUF_SQL, [anrufId, MANDANT.id]);
    await setzeFrist(sql, { callId: anrufId, art: "abfrage", inZeit: "-1 minute" });
    const a = mitA ? await starte(SCHNELLER_TAKT) : null;
    return await lauf({ a, b, sql, aenderungen, hole, holeRoh, holeAlsFremder, holeOhneMandant, frageAuf, keineOffenenTransaktionen });
  } finally {
    for (const abbruch of offene) abbruch.abort();
    await Promise.all(gestartet.map((instanz) => instanz.stop()));
    await aenderungen?.schliessen();
    await verwaltung.end();
  }
}

const mitZweiInstanzen = (t, anrufId, lauf) => mitInstanzen(t, { anrufId, mitA: true }, lauf);
const mitInstanzB = (t, anrufId, lauf) => mitInstanzen(t, { anrufId, mitA: false }, lauf);

const unterSperre = async (sql, arbeit) => {
  await sql("BEGIN");
  await sql("LOCK TABLE call IN ACCESS EXCLUSIVE MODE");
  try {
    return await arbeit();
  } finally {
    await sql("COMMIT");
  }
};

const bisAusgabe = (t, instanz, meldung) =>
  warteBis(
    t,
    { quellen: [instanz.ereignisse], kind: instanz.child, ausgabe: () => instanz.stdout },
    () => instanz.stdout.includes(meldung),
  );

const fragenBis = (t, { sql, aenderungen, anrufId }, genug) =>
  warteBis(t, { quellen: [aenderungen] }, async () => {
    const fragen = (await sql(FRAGEN_SQL, [anrufId])).rows[0].consults;
    return genug(fragen) ? fragen : false;
  });

test(
  "Eine Rueckfrage von Instanz A liefert der Abruf auf Instanz B mit gleicher eventId und gleichen Fragen, nach der Antwort auf A kein zweites Mal",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitZweiInstanzen(t, "call_kl_1", async ({ a, b, sql, aenderungen, hole, frageAuf }) => {
      await bisAusgabe(t, a, ABFRAGE_MELDUNG);
      const frage = frageAuf(a);
      const [gestellt] = await fragenBis(
        t,
        { sql, aenderungen, anrufId: "call_kl_1" },
        (fragen) => Array.isArray(fragen) && fragen.length === 1,
      );
      const ereignis = await hole(b);
      assert.equal(ereignis.event, "consult");
      assert.equal(ereignis.eventId, gestellt.id);
      assert.deepEqual(ereignis.questions, gestellt.questions);
      assert.ok(ereignis.questions.length > 0);
      const antwort = await abrufMitFrist(`${a.localUrl}/api/calls/call_kl_1/consult/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Internal-Identity": MANDANT.sub },
        body: JSON.stringify({ event_id: gestellt.id, status: "final", answers: ["Ja"] }),
      });
      assert.equal(antwort.status, 200);
      await frage;
      await fragenBis(t, { sql, aenderungen, anrufId: "call_kl_1" }, (fragen) => fragen[0].status !== "open");
      assert.deepEqual(await hole(b), KEIN_EREIGNIS);
    });
  },
);

test(
  "Endet der Anruf auf Instanz A, liefert der Abruf auf Instanz B das Ende",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzB(t, "call_kl_2", async ({ b, sql, hole }) => {
      await sql(BEENDEN_SQL, ["call_kl_2"]);
      assert.deepEqual(await hole(b), ENDE_EREIGNIS);
    });
  },
);

test(
  "Antwortet die Datenbank beim Lesen nicht, liefert der Abruf 500 statt none oder des Endes",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzB(t, "call_kl_3", async ({ b, sql, hole, holeRoh, keineOffenenTransaktionen }) => {
      await sql(BEENDEN_SQL, ["call_kl_3"]);
      assert.deepEqual(await hole(b), ENDE_EREIGNIS);
      const antwort = await unterSperre(sql, async () => {
        const roh = await holeRoh(b);
        await keineOffenenTransaktionen();
        return roh;
      });
      assert.equal(antwort.status, HTTP_SERVER_ERROR);
      assert.match(b.stdout, DB_FRIST_FEHLER, b.stdout);
    });
  },
);

test(
  "Faellt die Lesung auf der Instanz aus, die den Anruf kennt, liefert der Abruf 500 statt none",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitZweiInstanzen(t, "call_kl_5", async ({ a, sql, holeRoh }) => {
      await sql(BEENDEN_SQL, ["call_kl_5"]);
      const antwort = await unterSperre(sql, () => holeRoh(a));
      assert.equal(antwort.status, HTTP_SERVER_ERROR);
      assert.match(a.stdout, DB_FRIST_FEHLER, a.stdout);
    });
  },
);

test(
  "Ein Anruf eines anderen Mandanten und eine unbekannte Anruf-ID liefern auf Instanz B 404",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzB(t, "call_kl_4", async ({ b, holeRoh, holeAlsFremder, holeOhneMandant, keineOffenenTransaktionen }) => {
      assert.equal((await holeAlsFremder(b)).status, 404);
      assert.equal((await holeOhneMandant(b)).status, 404);
      assert.equal((await holeRoh(b, "call_kl_unbekannt")).status, 404);
      await keineOffenenTransaktionen();
      assert.equal((await holeRoh(b)).status, 200);
    });
  },
);
