import assert from "node:assert/strict";
import pg from "pg";
import test from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { gemeinsameAbfragenMelden } from "../gemeinsam/gemeinsame-abfrage-gemeldet.js";
import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { postgresAenderungen, postgresVorhanden, seedeMandant, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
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
const HTTP_OK = 200;
const HTTP_SERVER_ERROR = 500;
const HALTEFRIST_MS = 22_000;
const RUNDEN_BIS_NUR_NOCH_AENDERUNGEN_ZAEHLEN = 3;
const OFFENE_ABFRAGEN_SQL = "SELECT count(*)::int AS anzahl FROM konsult_platz";
const LESEFRIST_LAEUFT_AB_SQL = `CREATE FUNCTION lesefrist_laeuft_ab() RETURNS boolean LANGUAGE plpgsql AS $$
  BEGIN
    IF current_setting('lock_timeout') <> '0' THEN
      RAISE EXCEPTION 'canceling statement due to lock timeout' USING ERRCODE = 'lock_not_available';
    END IF;
    RETURN true;
  END $$;
  CREATE POLICY lesefrist_laeuft_ab ON call AS RESTRICTIVE FOR SELECT USING (lesefrist_laeuft_ab())`;
const LESEN_WIEDER_FREI_SQL = "DROP POLICY lesefrist_laeuft_ab ON call; DROP FUNCTION lesefrist_laeuft_ab()";

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

async function mitInstanzen(t, { anrufId, mitA }, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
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
    });
  const hole = async (instanz) => (await holeVon(MANDANT.sub)(instanz)).json();
  const holeRoh = holeVon(MANDANT.sub);
  const holeAlsFremder = holeVon(FREMDER.sub);
  const holeOhneMandant = async (instanz) =>
    abrufMitFrist(`${instanz.localUrl}/api/calls/${anrufId}/consult`);
  const offeneTransaktionen = async () => {
    const { rows } = await mitVerbindung(adminAdresse(db.adresse), (beobachter) =>
      beobachter.query(OFFENE_TRANSAKTIONEN_SQL, [verwaltung.processID]),
    );
    return rows[0].anzahl;
  };
  const keineOffenenTransaktionen = () =>
    warteBis(t, { quellen: [sperren] }, async () => Boolean(await sperren.lesen()) && (await offeneTransaktionen()) === 0);
  const abfrageWirdGehalten = (instanz) =>
    warteBis(
      t,
      { quellen: [aenderungen, instanz.ereignisse], kind: instanz.child, ausgabe: () => instanz.stdout },
      async () => (await sql(OFFENE_ABFRAGEN_SQL)).rows[0].anzahl === 1,
    );
  const abrufWartetAufAenderung = async (instanz) => {
    const runden = await gemeinsameAbfragenMelden(verwaltung, anrufId);
    const abruf = hole(instanz);
    abruf.catch(() => {});
    await warteBis(
      t,
      { quellen: [runden], kind: instanz.child, ausgabe: () => instanz.stdout },
      () => runden.anzahl >= RUNDEN_BIS_NUR_NOCH_AENDERUNGEN_ZAEHLEN,
    );
    return { abruf };
  };
  const nachAblaufDerHaltefrist = async (instanz, abfrage) => {
    await abfrageWirdGehalten(instanz);
    await uhrVorstellen(instanz, HALTEFRIST_MS);
    return abfrage;
  };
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
    return await lauf({ a, b, sql, aenderungen, hole, holeRoh, holeAlsFremder, holeOhneMandant, frageAuf, keineOffenenTransaktionen, abfrageWirdGehalten, abrufWartetAufAenderung, nachAblaufDerHaltefrist });
  } finally {
    for (const abbruch of offene) abbruch.abort();
    await Promise.all(gestartet.map((instanz) => instanz.stop()));
    await aenderungen?.schliessen();
    await verwaltung.end();
  }
}

const mitZweiInstanzen = (t, anrufId, lauf) => mitInstanzen(t, { anrufId, mitA: true }, lauf);
const mitInstanzB = (t, anrufId, lauf) => mitInstanzen(t, { anrufId, mitA: false }, lauf);

const waehrendDatenbankNichtAntwortet = async (sql, arbeit) => {
  await sql(LESEFRIST_LAEUFT_AB_SQL);
  try {
    return await arbeit();
  } finally {
    await sql(LESEN_WIEDER_FREI_SQL);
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
    await mitZweiInstanzen(t, "call_kl_1", async ({ a, b, sql, aenderungen, hole, frageAuf, nachAblaufDerHaltefrist }) => {
      await bisAusgabe(t, a, ABFRAGE_MELDUNG);
      await uhrAnhalten(a);
      await uhrAnhalten(b);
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
      assert.deepEqual(await nachAblaufDerHaltefrist(b, hole(b)), KEIN_EREIGNIS);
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
  "Fragt der Agent auf Instanz A nach, waehrend der Abruf auf Instanz B schon wartet, liefert B die Rueckfrage mit gleicher eventId und gleichen Fragen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitZweiInstanzen(t, "call_kl_7", async ({ a, b, sql, aenderungen, frageAuf, abrufWartetAufAenderung }) => {
      await bisAusgabe(t, a, "[el-outbound] Ergebnisabruf fehlgeschlagen (call=call_kl_7)");
      await uhrAnhalten(a);
      await uhrAnhalten(b);
      const { abruf } = await abrufWartetAufAenderung(b);
      frageAuf(a);
      const [gestellt] = await fragenBis(
        t,
        { sql, aenderungen, anrufId: "call_kl_7" },
        (fragen) => Array.isArray(fragen) && fragen.length === 1,
      );
      assert.ok(gestellt.questions.length > 0);
      assert.deepEqual(await abruf, { event: "consult", eventId: gestellt.id, questions: gestellt.questions });
    });
  },
);

test(
  "Endet der Anruf, waehrend der Abruf auf Instanz B schon wartet, liefert B das Ende",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzB(t, "call_kl_8", async ({ b, sql, abrufWartetAufAenderung }) => {
      await uhrAnhalten(b);
      const { abruf } = await abrufWartetAufAenderung(b);
      await sql(BEENDEN_SQL, ["call_kl_8"]);
      assert.deepEqual(await abruf, ENDE_EREIGNIS);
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
      const antwort = await waehrendDatenbankNichtAntwortet(sql, async () => {
        const roh = await holeRoh(b);
        await keineOffenenTransaktionen();
        return roh;
      });
      assert.equal(antwort.status, HTTP_SERVER_ERROR);
    });
  },
);

test(
  "Antwortet die Datenbank erst waehrend des Haltens nicht mehr, endet der Abruf an der Haltefrist mit none statt mit einem Fehler",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzB(t, "call_kl_6", async ({ b, sql, holeRoh, abfrageWirdGehalten }) => {
      await uhrAnhalten(b);
      const abfrage = holeRoh(b);
      await abfrageWirdGehalten(b);
      const antwort = await waehrendDatenbankNichtAntwortet(sql, async () => {
        await uhrVorstellen(b, HALTEFRIST_MS);
        return abfrage;
      });
      assert.equal(antwort.status, HTTP_OK);
      assert.deepEqual(await antwort.json(), KEIN_EREIGNIS);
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
      const antwort = await waehrendDatenbankNichtAntwortet(sql, () => holeRoh(a));
      assert.equal(antwort.status, HTTP_SERVER_ERROR);
    });
  },
);

test(
  "Ein Anruf eines anderen Mandanten und eine unbekannte Anruf-ID liefern auf Instanz B 404",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzB(t, "call_kl_4", async ({ b, holeRoh, holeAlsFremder, holeOhneMandant, keineOffenenTransaktionen, nachAblaufDerHaltefrist }) => {
      assert.equal((await holeAlsFremder(b)).status, 404);
      assert.equal((await holeOhneMandant(b)).status, 404);
      assert.equal((await holeRoh(b, "call_kl_unbekannt")).status, 404);
      await keineOffenenTransaktionen();
      await uhrAnhalten(b);
      assert.equal((await nachAblaufDerHaltefrist(b, holeRoh(b))).status, 200);
    });
  },
);
