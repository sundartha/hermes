import assert from "node:assert/strict";
import pg from "pg";
import test from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { gemeinsameAbfragenMelden } from "../gemeinsam/gemeinsame-abfrage-gemeldet.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { postgresAenderungen, postgresVorhanden, seedeMandant, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const ZUSTELLFRIST_MS = 2_000;
const BESTAETIGUNGSFRIST_MS = 22_000;
const ANTWORTFRIST_MS = 30_000;
const MANDANT = { id: "tenant_kz_0", sub: "sub-kz-0", e164: "+4930555000700" };
const FREMDER = { id: "tenant_kz_1", sub: "sub-kz-1", e164: "+4930555000701" };
const WERKZEUG_TOKEN = "el-tool-token-kz-testgeheim";
const UMGEBUNG = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: WERKZEUG_TOKEN,
});
const FRIST_UMGEBUNG = Object.freeze({
  EL_CONSULT_DELIVERY_MS: String(ZUSTELLFRIST_MS),
  EL_CONSULT_ACK_MS: "20000",
  EL_CONSULT_ANSWER_MS: "30000",
});
const FRAGE_GESTELLT = "[consult-raised] gestellt";
const abfrageMeldung = (anrufId) => `[el-outbound] Ergebnisabruf fehlgeschlagen (call=${anrufId})`;
const SCHNELLER_TAKT = Object.freeze({ FRISTEN_TAKT_MS: "40", ...FRIST_UMGEBUNG });
const RUNDEN_BIS_NUR_NOCH_AENDERUNGEN_ZAEHLEN = 3;
const FRAGE = "Darf ich zusagen?";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at,
    elevenlabs_conversation_id, max_duration_s, answered_at)
  VALUES ($1, $2, $1 || '_token', 'outbound', 'active', (SELECT e164 FROM number WHERE tenant_id = $2), '+4915112340000', 'Test', now()::text,
    'conv_' || $1, 300, now()::text)`;
const FREMDER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at,
    max_duration_s, consults)
  VALUES ($1, $2, $1 || '_token', 'outbound', 'active', (SELECT e164 FROM number WHERE tenant_id = $2), '+4915112340000', 'Test', now()::text,
    300, $3::jsonb)`;
const FRAGEN_SQL = "SELECT consults FROM call WHERE id = $1";
const ALLE_TORE_AUF_SQL = "SELECT pg_advisory_unlock_all()";
const MELDUNGSSPRACHE_SQL = `DO $$ BEGIN
  EXECUTE format('ALTER DATABASE %I SET lc_messages = ''C''', current_database());
END $$`;

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

async function mitInstanzen(t, anrufId, lauf) {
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
  const hole = async (instanz) =>
    (
      await abrufMitFrist(`${instanz.localUrl}/api/calls/${anrufId}/consult`, {
        headers: { "X-Internal-Identity": MANDANT.sub },
      })
    ).json();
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
    }).then((antwort) => antwort.json(), () => null);
  };
  const antworteAuf = (instanz, eventId) =>
    abrufMitFrist(`${instanz.localUrl}/api/calls/${anrufId}/consult/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Identity": MANDANT.sub },
      body: JSON.stringify({ event_id: eventId, status: "final", answers: ["Ja"] }),
    });
  try {
    await (await starte()).stop();
    aenderungen = await postgresAenderungen(t, db.adresse);
    await seedeMandant(sql, MANDANT);
    await seedeMandant(sql, FREMDER);
    const b = await starte();
    await sql(ANRUF_SQL, [anrufId, MANDANT.id]);
    await setzeFrist(sql, { callId: anrufId, art: "abfrage", inZeit: "-1 minute" });
    const a = await starte(SCHNELLER_TAKT);
    await warteBis(
      t,
      { quellen: [a.ereignisse, b.ereignisse], kind: a.child, ausgabe: () => a.stdout },
      () => [a, b].some((instanz) => instanz.stdout.includes(abfrageMeldung(anrufId))),
    );
    const fragenBis = (genug) =>
      warteBis(t, { quellen: [aenderungen] }, async () => {
        const fragen = (await sql(FRAGEN_SQL, [anrufId])).rows[0].consults;
        return genug(fragen) ? fragen : false;
      });
    const gestellt = async (instanz) => {
      await warteBis(t, { quellen: [instanz.ereignisse], kind: instanz.child, ausgabe: () => instanz.stdout }, () => instanz.stdout.includes(FRAGE_GESTELLT));
      return (await fragenBis((fragen) => Array.isArray(fragen) && fragen.length === 1))[0];
    };
    const nichtMehrOffen = async () => (await fragenBis((fragen) => fragen[0].status !== "open"))[0];
    const wartetNurNochAufAenderungen = async (instanz) => {
      const runden = await gemeinsameAbfragenMelden(verwaltung, anrufId);
      await warteBis(
        t,
        { quellen: [runden], kind: instanz.child, ausgabe: () => instanz.stdout },
        () => runden.anzahl >= RUNDEN_BIS_NUR_NOCH_AENDERUNGEN_ZAEHLEN,
      );
    };
    await uhrAnhalten(a);
    await uhrAnhalten(b);
    return await lauf({ wartetNurNochAufAenderungen, a, b, sql, sperren, hole, frageAuf, antworteAuf, gestellt, nichtMehrOffen });
  } finally {
    await sql(ALLE_TORE_AUF_SQL);
    for (const abbruch of offene) abbruch.abort();
    await Promise.all(gestartet.map((instanz) => instanz.stop()));
    await aenderungen?.schliessen();
    await verwaltung.end();
  }
}

test(
  "Holt der Agent die Rueckfrage von Instanz A ueber Instanz B ab, steht die Zustellzeit in der Datenbank und A bricht erst nach der Bestaetigungsfrist mit not_acked ab",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzen(t, "call_kz_1", async ({ a, b, sql, hole, frageAuf, gestellt, nichtMehrOffen }) => {
      const frage = frageAuf(a);
      await gestellt(a);
      assert.equal((await hole(b)).event, "consult");
      const [danach] = (await sql(FRAGEN_SQL, ["call_kz_1"])).rows[0].consults;
      assert.match(danach.askDeliveredAt, /^\d{4}-\d{2}-\d{2}T/);
      assert.equal((await hole(b)).event, "consult");
      const [zweiter] = (await sql(FRAGEN_SQL, ["call_kz_1"])).rows[0].consults;
      assert.equal(zweiter.askDeliveredAt, danach.askDeliveredAt);
      await uhrVorstellen(a, BESTAETIGUNGSFRIST_MS);
      const abgebrochen = await nichtMehrOffen();
      assert.equal(abgebrochen.status, "timed_out");
      assert.equal(abgebrochen.timeoutReason, "not_acked");
      await frage;
    });
  },
);

test(
  "Antwortet der Auftraggeber nach der Zustellfrist auf eine ueber Instanz B abgeholte Rueckfrage, bekommt der Anbieter die Antwort",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzen(t, "call_kz_antwort", async ({ a, b, hole, frageAuf, antworteAuf, gestellt }) => {
      const frage = frageAuf(a);
      const gestelltFrage = await gestellt(a);
      assert.equal((await hole(b)).event, "consult");
      await uhrVorstellen(a, BESTAETIGUNGSFRIST_MS - 1);
      assert.equal((await antworteAuf(a, gestelltFrage.id)).status, 200);
      assert.match(JSON.stringify(await frage), /Ja/);
    });
  },
);

test(
  "Antwortet der Auftraggeber ueber Instanz B, waehrend der Telefon-Agent auf Instanz A wartet, bekommt der Anbieter die Antwort",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzen(t, "call_kz_antwort_b", async ({ a, b, frageAuf, antworteAuf, gestellt, wartetNurNochAufAenderungen }) => {
      const frage = frageAuf(a);
      const gestelltFrage = await gestellt(a);
      await wartetNurNochAufAenderungen(a);
      assert.equal((await antworteAuf(b, gestelltFrage.id)).status, 200);
      const { status, answer } = await frage;
      assert.equal(status, "answered");
      assert.match(answer, /Ja/);
    });
  },
);

test(
  "Holt niemand die Rueckfrage ab, bricht A sie nach der Zustellfrist mit not_delivered ab und die Zustellzeit bleibt leer",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzen(t, "call_kz_2", async ({ a, frageAuf, gestellt, nichtMehrOffen }) => {
      const frage = frageAuf(a);
      const gestelltFrage = await gestellt(a);
      await uhrVorstellen(a, ZUSTELLFRIST_MS);
      const abgebrochen = await nichtMehrOffen();
      assert.equal(abgebrochen.id, gestelltFrage.id);
      assert.equal(abgebrochen.status, "timed_out");
      assert.equal(abgebrochen.timeoutReason, "not_delivered");
      assert.equal(abgebrochen.askDeliveredAt, undefined);
      await frage;
    });
  },
);

test(
  "Die Zustellung ueber Instanz B aendert keine Zeile eines anderen Mandanten mit derselben eventId",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzen(t, "call_kz_3", async ({ a, b, sql, hole, frageAuf, antworteAuf, gestellt }) => {
      const frage = frageAuf(a);
      const gestelltFrage = await gestellt(a);
      await sql(FREMDER_ANRUF_SQL, ["call_kz_fremd", FREMDER.id, JSON.stringify([gestelltFrage])]);
      assert.equal((await hole(b)).event, "consult");
      const [eigene] = (await sql(FRAGEN_SQL, ["call_kz_3"])).rows[0].consults;
      assert.ok(eigene.askDeliveredAt);
      const [fremde] = (await sql(FRAGEN_SQL, ["call_kz_fremd"])).rows[0].consults;
      assert.equal(fremde.id, gestelltFrage.id);
      assert.equal(fremde.askDeliveredAt, undefined);
      assert.equal((await antworteAuf(a, gestelltFrage.id)).status, 200);
      await frage;
    });
  },
);

const UNLESBAR_SQL = `CREATE FUNCTION anruf_unlesbar() RETURNS boolean LANGUAGE plpgsql AS $$
  BEGIN IF current_query() = 'SELECT * FROM call WHERE id = $1' THEN RAISE EXCEPTION 'Anruf unlesbar'; END IF; RETURN true; END $$;
  CREATE POLICY anruf_unlesbar ON call AS RESTRICTIVE FOR SELECT USING (anruf_unlesbar())`;

test(
  "Laesst sich der Anruf waehrend des Wartens nicht lesen, endet es nach der Zustellfrist mit not_delivered statt mit einem Fehler",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzen(t, "call_kz_4", async ({ a, sql, frageAuf, gestellt, nichtMehrOffen }) => {
      const frage = frageAuf(a);
      await gestellt(a);
      await sql(UNLESBAR_SQL);
      await uhrVorstellen(a, ZUSTELLFRIST_MS);
      const { status, reason } = await frage;
      assert.deepEqual({ status, reason }, { status: "timeout", reason: "not_delivered" });
      assert.equal((await nichtMehrOffen()).timeoutReason, "not_delivered");
    });
  },
);

const TORWAECHTER_SCHLUESSEL = 604401;
const TORWAECHTER_SQL = `CREATE FUNCTION zustellung_tor() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN PERFORM pg_advisory_lock(${TORWAECHTER_SCHLUESSEL}); PERFORM pg_advisory_unlock(${TORWAECHTER_SCHLUESSEL}); RETURN NULL; END $$;
  CREATE TRIGGER zustellung_tor BEFORE UPDATE OF consults ON call FOR EACH STATEMENT EXECUTE FUNCTION zustellung_tor()`;
const TOR_ZU_SQL = `SELECT pg_advisory_lock(${TORWAECHTER_SCHLUESSEL})`;
const TOR_AUF_SQL = `SELECT pg_advisory_unlock(${TORWAECHTER_SCHLUESSEL})`;
const WARTENDE_ZUSTELLUNG_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'UPDATE call SET consults = (%'`;
const STATUS_SETZEN_SQL = `UPDATE call SET consults = jsonb_set(consults, '{0,status}', to_jsonb($2::text)) WHERE id = $1`;

const wartendBis = (t, { sql, sperren }, abfrage) =>
  warteBis(t, { quellen: [sperren] }, async () => Boolean(await sperren.lesen()) && (await sql(abfrage)).rows[0].anzahl > 0);

const ZUSTELLUNG_NACH_STATUSWECHSEL = [
  ["answered", "beantwortet"],
  ["expired", "abgelaufen"],
];

test(
  "Bleibt die Rueckfrage bis zur Zustellmarke offen, setzt der Abruf ueber Instanz B askDeliveredAt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzen(t, "call_kz_offen", async ({ b, sql, hole, frageAuf, antworteAuf, gestellt }) => {
      const frage = frageAuf(b);
      const gestelltFrage = await gestellt(b);
      assert.equal((await hole(b)).event, "consult");
      const [danach] = (await sql(FRAGEN_SQL, ["call_kz_offen"])).rows[0].consults;
      assert.equal(danach.status, "open");
      assert.match(danach.askDeliveredAt, /^\d{4}-\d{2}-\d{2}T/);
      assert.equal((await antworteAuf(b, gestelltFrage.id)).status, 200);
      await frage;
    });
  },
);

for (const [status, bezeichnung] of ZUSTELLUNG_NACH_STATUSWECHSEL) {
  test(
    `Wird die Rueckfrage zwischen Lesen und Zustellmarke ${bezeichnung} (${status}), bleibt askDeliveredAt leer`,
    { timeout: ZEITGRENZE_MS },
    async (t) => {
      if (!postgresVorhanden()) return;
      const anrufId = `call_kz_${status}`;
      await mitInstanzen(t, anrufId, async ({ a, b, sql, sperren, hole, frageAuf, gestellt }) => {
        const frage = frageAuf(a);
        await gestellt(a);
        await sql(TORWAECHTER_SQL);
        await sql(TOR_ZU_SQL);
        const abruf = hole(b);
        await wartendBis(t, { sql, sperren }, WARTENDE_ZUSTELLUNG_SQL);
        await sql(STATUS_SETZEN_SQL, [anrufId, status]);
        await sql(TOR_AUF_SQL);
        assert.equal((await abruf).event, "consult");
        const [danach] = (await sql(FRAGEN_SQL, [anrufId])).rows[0].consults;
        assert.equal(danach.status, status);
        assert.equal(danach.askDeliveredAt, undefined);
        await frage;
      });
    },
  );
}

test(
  "Bleibt die Rueckfrage zwischen Lesen und Zustellmarke offen (open), setzt der ueber das Tor angehaltene Abruf askDeliveredAt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzen(t, "call_kz_open_tor", async ({ a, b, sql, sperren, hole, frageAuf, antworteAuf, gestellt }) => {
      const frage = frageAuf(a);
      const gestelltFrage = await gestellt(a);
      await sql(TORWAECHTER_SQL);
      await sql(TOR_ZU_SQL);
      const abruf = hole(b);
      await wartendBis(t, { sql, sperren }, WARTENDE_ZUSTELLUNG_SQL);
      await sql(TOR_AUF_SQL);
      assert.equal((await abruf).event, "consult");
      const [danach] = (await sql(FRAGEN_SQL, ["call_kz_open_tor"])).rows[0].consults;
      assert.equal(danach.status, "open");
      assert.match(danach.askDeliveredAt, /^\d{4}-\d{2}-\d{2}T/);
      assert.equal((await antworteAuf(a, gestelltFrage.id)).status, 200);
      await frage;
    });
  },
);

const SCHREIBER_SCHLUESSEL = 604402;
const SCHREIBER_TOR_SQL = `CREATE FUNCTION schreiber_tor() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF current_query() ~ 'consults\\s*=\\s*\\$' THEN
      PERFORM pg_advisory_lock(${SCHREIBER_SCHLUESSEL}); PERFORM pg_advisory_unlock(${SCHREIBER_SCHLUESSEL});
    END IF;
    RETURN NULL;
  END $$;
  CREATE TRIGGER schreiber_tor BEFORE UPDATE ON call FOR EACH STATEMENT EXECUTE FUNCTION schreiber_tor()`;
const SCHREIBER_ZU_SQL = `SELECT pg_advisory_lock(${SCHREIBER_SCHLUESSEL})`;
const SCHREIBER_AUF_SQL = `SELECT pg_advisory_unlock(${SCHREIBER_SCHLUESSEL})`;
const ANGEHALTENER_SCHREIBER_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event = 'advisory' AND query ~ 'consults\\s*=\\s*\\$'`;
const WARTEND_AUF_DIE_ZEILE_SQL = `SELECT count(*)::int AS anzahl FROM pg_stat_activity
  WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event <> 'advisory'`;
const SCHREIBER_AN_CALL_FERTIG_SQL = "BEGIN; LOCK TABLE call IN ACCESS EXCLUSIVE MODE; COMMIT";
const ERSTE_ZUSTELLZEIT = "2020-01-01T00:00:00.000Z";
const ZUSTELLZEIT_SETZEN_SQL = `UPDATE call SET consults = jsonb_set(consults, '{0,askDeliveredAt}', to_jsonb($2::text)) WHERE id = $1`;

function fluss({ t, a, sql, sperren }, anrufId) {
  const bestaetige = (eventId, status, answers) =>
    abrufMitFrist(`${a.localUrl}/api/calls/${anrufId}/consult/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Identity": MANDANT.sub },
      body: JSON.stringify({ event_id: eventId, status, answers }),
    });
  const toranlage = async () => {
    await sql(SCHREIBER_TOR_SQL);
    await sql(SCHREIBER_ZU_SQL);
  };
  const angehaltenerSchreiber = async () => {
    await wartendBis(t, { sql, sperren }, ANGEHALTENER_SCHREIBER_SQL);
    return true;
  };
  const wartendAufDieZeile = () => wartendBis(t, { sql, sperren }, WARTEND_AUF_DIE_ZEILE_SQL);
  const freigeben = async () => {
    await sql(SCHREIBER_AUF_SQL);
    await sql(SCHREIBER_AN_CALL_FERTIG_SQL);
  };
  return { bestaetige, toranlage, angehaltenerSchreiber, wartendAufDieZeile, freigeben };
}

async function abgeholtWaehrendASchreibt(t, anrufId, { a, b, sql, sperren, hole, gestellt }) {
  const werkzeug = fluss({ t, a, sql, sperren }, anrufId);
  const gestelltFrage = await gestellt(a);
  await werkzeug.toranlage();
  const schreiben = werkzeug.bestaetige(gestelltFrage.id, "working");
  assert.ok(await werkzeug.angehaltenerSchreiber(), "die Bestaetigung von A schreibt die Rueckfrage direkt auf die Zeile und wartet dort am Tor");
  const abruf = hole(b);
  await werkzeug.wartendAufDieZeile();
  await werkzeug.freigeben();
  assert.equal((await schreiben).status, 200);
  assert.equal((await abruf).event, "consult");
  const [vonB] = (await sql(FRAGEN_SQL, [anrufId])).rows[0].consults;
  assert.match(vonB.askDeliveredAt, /^\d{4}-\d{2}-\d{2}T/);
  return vonB;
}

test(
  "Schreibt A zwischen dem Abruf ueber B und ihrem naechsten Tick den Anruf, bleibt die Zustellzeit von B in der Datenbank und A bricht erst nach der Antwortfrist mit timeout ab",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzen(t, "call_kz_flush_1", async (instanzen) => {
      const { a, frageAuf, nichtMehrOffen } = instanzen;
      const frage = frageAuf(a);
      const vonB = await abgeholtWaehrendASchreibt(t, "call_kz_flush_1", instanzen);
      await uhrVorstellen(a, ANTWORTFRIST_MS);
      const abgebrochen = await nichtMehrOffen();
      assert.equal(abgebrochen.status, "timed_out");
      assert.equal(abgebrochen.timeoutReason, "timeout");
      assert.equal(abgebrochen.askDeliveredAt, vonB.askDeliveredAt);
      await frage;
    });
  },
);

test(
  "Antwortet der Auftraggeber kurz vor der Antwortfrist auf eine bestaetigte Rueckfrage, bekommt der Anbieter die Antwort und die Zustellzeit von B bleibt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzen(t, "call_kz_flush_5", async (instanzen) => {
      const { a, sql, frageAuf, antworteAuf } = instanzen;
      const frage = frageAuf(a);
      const vonB = await abgeholtWaehrendASchreibt(t, "call_kz_flush_5", instanzen);
      await uhrVorstellen(a, ANTWORTFRIST_MS - 1);
      assert.equal((await antworteAuf(a, vonB.id)).status, 200);
      assert.match(JSON.stringify(await frage), /Ja/);
      const [danach] = (await sql(FRAGEN_SQL, ["call_kz_flush_5"])).rows[0].consults;
      assert.equal(danach.askDeliveredAt, vonB.askDeliveredAt);
    });
  },
);

test(
  "Steht in der Datenbank schon eine Zustellzeit, gewinnt sie gegen den Wert im Spiegel von A, wenn A den Anruf schreibt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzen(t, "call_kz_flush_2", async ({ a, sql, sperren, hole, frageAuf, antworteAuf, gestellt }) => {
      const werkzeug = fluss({ t, a, sql, sperren }, "call_kz_flush_2");
      const frage = frageAuf(a);
      const gestelltFrage = await gestellt(a);
      assert.equal((await hole(a)).event, "consult");
      const [vonA] = (await sql(FRAGEN_SQL, ["call_kz_flush_2"])).rows[0].consults;
      assert.match(vonA.askDeliveredAt, /^\d{4}-\d{2}-\d{2}T/);
      assert.notEqual(vonA.askDeliveredAt, ERSTE_ZUSTELLZEIT);
      await sql(SCHREIBER_AN_CALL_FERTIG_SQL);
      await sql(ZUSTELLZEIT_SETZEN_SQL, ["call_kz_flush_2", ERSTE_ZUSTELLZEIT]);
      assert.equal((await werkzeug.bestaetige(gestelltFrage.id, "working")).status, 200);
      const [danach] = (await sql(FRAGEN_SQL, ["call_kz_flush_2"])).rows[0].consults;
      assert.equal(danach.askDeliveredAt, ERSTE_ZUSTELLZEIT);
      assert.equal((await antworteAuf(a, gestelltFrage.id)).status, 200);
      await frage;
    });
  },
);

test(
  "Holt niemand die Rueckfrage ab und schreibt A den Anruf zwischendurch, bleibt die Zustellzeit leer und A bricht mit not_delivered ab",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzen(t, "call_kz_flush_3", async ({ a, sql, sperren, frageAuf, gestellt, nichtMehrOffen }) => {
      const werkzeug = fluss({ t, a, sql, sperren }, "call_kz_flush_3");
      const frage = frageAuf(a);
      const gestelltFrage = await gestellt(a);
      assert.equal((await werkzeug.bestaetige(gestelltFrage.id, "working")).status, 200);
      await uhrVorstellen(a, ZUSTELLFRIST_MS);
      const abgebrochen = await nichtMehrOffen();
      assert.equal(abgebrochen.status, "timed_out");
      assert.equal(abgebrochen.timeoutReason, "not_delivered");
      assert.equal(abgebrochen.askDeliveredAt, undefined);
      await frage;
    });
  },
);

test(
  "Beantwortet A die Rueckfrage, waehrend B die Zustellzeit setzt, gelten Status und Antwort von A und die Zustellzeit von B bleibt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzen(t, "call_kz_flush_4", async ({ a, b, sql, sperren, hole, frageAuf, gestellt }) => {
      const werkzeug = fluss({ t, a, sql, sperren }, "call_kz_flush_4");
      const frage = frageAuf(a);
      const gestelltFrage = await gestellt(a);
      assert.equal((await hole(b)).event, "consult");
      const [vonB] = (await sql(FRAGEN_SQL, ["call_kz_flush_4"])).rows[0].consults;
      assert.equal((await werkzeug.bestaetige(gestelltFrage.id, "final", ["Ja"])).status, 200);
      const [danach] = (await sql(FRAGEN_SQL, ["call_kz_flush_4"])).rows[0].consults;
      assert.equal(danach.status, "answered", "die Antwort von A steht nach der Bestaetigung auf der Zeile");
      assert.equal(danach.askDeliveredAt, vonB.askDeliveredAt);
      assert.match(JSON.stringify(await frage), /Ja/);
    });
  },
);
