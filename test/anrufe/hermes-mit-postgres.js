import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { afterEach } from "node:test";
import pg from "pg";

import { ANRUF_SPERRE_NAMENSRAUM } from "../../src/begriffe/speicher.ts";
import { echtWarten } from "../echt-warten.js";
import { attrappenFehlerText, fristAblaufMeldung, instanzAusgabeText } from "../gemeinsam/instanz-ausgabe.js";
import { entnimmAufgehobeneAusgaben, hebeAusgabenAuf } from "../gemeinsam/instanz-ausgabe.js";
import { BASE_ENV, OWNER_TEST_FIRST_NAME, OWNER_TEST_LAST_NAME, ROOT, startServer, startServerExpectExit, tempDataDir } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { pgSpeicherUmgebung, pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { STDIN_FUER_ELTERNWAECHTER } from "../gemeinsam/elternwaechter.mjs";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { starteAnrufstartAttrappe } from "./elevenlabs-anrufstart-attrappe.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { starteAttrappe } from "./attrappen-server.js";

const SQL_FRIST_MS = 30_000;
const SQL_TAKT_MS = 50;
const ZIEL_VORWAHL = "+49151123401";
const ZIEL_STELLEN = 3;
const ANRUFE_SQL = "SELECT id, status, failure_reason, to_e164 FROM call ORDER BY seq";
const REGISTRIERUNG = "phnum_pg_seed";

const EL_WEG = Object.freeze({
  ...elInboundInitSpawnEnv("agent_pg"),
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  TELNYX_CALL_CONTROL_APP_ID: "cc_app_pg",
  TELNYX_API_KEY: "KEYtest-pg",
  TELNYX_CONNECTION_ID: "conn_pg",
  TELNYX_ACCOUNT_SID: "acct_pg",
  ELEVENLABS_AGENT_PHONE_NUMBER_ID: "phnum_pg",
  ELEVENLABS_API_KEY: "el-pg-schluessel",
  ELEVENLABS_RESULT_POLL_MS: "60000",
});

const anbieterUmgebung = (url) => ({ ELEVENLABS_API_BASE: url, TELNYX_API_BASE: url });
const ANRUF_TOKEN_SQL = "SELECT stream_token, from_e164 FROM call WHERE id = $1";

let instanzZaehler = 0;

const mitPinnung = (env, mandantGepinnt = true) =>
  mandantGepinnt ? env : { ELEVENLABS_INBOUND_TENANT_IDS: "", ...env };

const AENDERUNG_KANAL = "hermes_test_aenderung";
const AENDERUNG_TRIGGER_SQL = `CREATE OR REPLACE FUNCTION ${AENDERUNG_KANAL}() RETURNS trigger LANGUAGE plpgsql AS $f$
  BEGIN PERFORM pg_notify('${AENDERUNG_KANAL}', TG_TABLE_NAME); RETURN NULL; END $f$;
DO $d$ DECLARE tabelle text; BEGIN
  FOR tabelle IN SELECT tablename FROM pg_tables WHERE schemaname = current_schema() LOOP
    EXECUTE format('CREATE OR REPLACE TRIGGER ${AENDERUNG_KANAL}_zeile AFTER INSERT OR UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION ${AENDERUNG_KANAL}()', tabelle);
    EXECUTE format('CREATE OR REPLACE TRIGGER ${AENDERUNG_KANAL}_leeren AFTER TRUNCATE ON %I
      FOR EACH STATEMENT EXECUTE FUNCTION ${AENDERUNG_KANAL}()', tabelle);
  END LOOP; END $d$`;

export async function postgresAenderungen(t, adresse) {
  const ziel = adminAdresse(adresse);
  await mitVerbindung(ziel, (verwaltung) => verwaltung.query(AENDERUNG_TRIGGER_SQL));
  const quelle = new EventEmitter();
  const hoerer = new pg.Client({ connectionString: ziel });
  const zustand = { offen: true };
  hoerer.on("error", () => (zustand.offen = false));
  hoerer.on("end", () => (zustand.offen = false));
  hoerer.on("notification", () => zustand.offen && quelle.emit("aenderung", "datenbank"));
  quelle.schliessen = async () => {
    zustand.offen = false;
    await hoerer.end().catch(() => {});
  };
  t.after(quelle.schliessen);
  await hoerer.connect();
  await hoerer.query(`LISTEN ${AENDERUNG_KANAL}`);
  return quelle;
}

function leseAnrufMitKontext({ db, srv, aenderungen }, callId, kontext) {
  const bedingung = async () => {
    const { rows } = await mitVerbindung(adminAdresse(db.adresse), (verwaltung) =>
      verwaltung.query(ANRUF_TOKEN_SQL, [callId]),
    );
    return rows[0] ? { streamToken: rows[0].stream_token, from: rows[0].from_e164 } : null;
  };
  const optionen = { quellen: [aenderungen], kind: srv.child, ausgabe: () => srv.stdout };
  if (kontext.zaehle) return kontext.zaehle({ name: "leseAnruf", callId }, optionen, bedingung);
  return warteBis(kontext, optionen, bedingung);
}

const einzelnWarten = (aenderungen, aktuell) => (t, bedingung, weitereQuellen = []) => {
  const { srv, anbieter } = aktuell();
  const quellen = [aenderungen, anbieter.ereignisse, srv.ereignisse, ...weitereQuellen];
  return warteBis(t, { quellen, kind: srv.child, ausgabe: () => srv.stdout }, bedingung);
};

const mitQuelle = (aenderungen, aktuell) =>
  aenderungen ? { aenderungen, warteBis: einzelnWarten(aenderungen, aktuell) } : {};

const quelleWennGewuenscht = (t, db, gewuenscht) => (gewuenscht ? postgresAenderungen(t, db.adresse) : undefined);

const anbieterQuellen = new Map();

function anbieterQuelle(t, db) {
  if (!anbieterQuellen.has(db.adresse)) {
    const quelle = postgresAenderungen(t, db.adresse);
    anbieterQuellen.set(db.adresse, quelle);
    t.after(() => anbieterQuellen.delete(db.adresse));
  }
  return anbieterQuellen.get(db.adresse);
}

export async function starteAnAnbieter(db, anbieter, env) {
  if (!db.t) return starteMitWarten({ db, anbieter, env });
  const warten = { t: db.t };
  const srv = await starteMitWarten({ db, anbieter, env, warten });
  warten.aenderungen = await anbieterQuelle(db.t, db);
  srv.aenderungen = warten.aenderungen;
  return srv;
}

async function starteMitWarten({ db, anbieter, env, warten }) {
  const host = `instanz-${(instanzZaehler += 1)}.agent.test`;
  const srv = await startServer({
    env: pgStartUmgebung(db.adresse, {
      ...EL_WEG,
      ...anbieterUmgebung(anbieter.url),
      PUBLIC_URL: `https://${host}`,
      ...env,
    }),
  });
  hebeAusgabenAuf();
  anbieter.verbinde({
    host,
    url: srv.localUrl,
    agentId: env.ELEVENLABS_AGENT_ID ?? EL_WEG.ELEVENLABS_AGENT_ID,
    leseAnruf: (callId, kontext) =>
      warten?.aenderungen && kontext
        ? leseAnrufMitKontext({ db, srv, aenderungen: warten.aenderungen }, callId, kontext)
        : leseAnrufBis(async () => {
        const { rows } = await mitVerbindung(adminAdresse(db.adresse), (verwaltung) =>
          verwaltung.query(ANRUF_TOKEN_SQL, [callId]),
        );
        return rows;
      }, callId),
  });
  return srv;
}

export function starteHermesAufEchtemPostgres(adresse, zusatz = {}) {
  return startServer({ env: pgStartUmgebung(adresse, zusatz) });
}

export function starteHermesAufPostgresBisAustritt(adresse, zusatz = {}) {
  return startServerExpectExit({ env: { ...pgSpeicherUmgebung(adresse), ...zusatz } });
}

const LAEUFT_AUF = /laeuft auf http:\/\/localhost:\d+/;

function starteNebenher(t, adresse, zusatz) {
  const kind = spawn(process.execPath, ["test/helpers/server-mit-elternwaechter.mjs"], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...pgStartUmgebung(adresse, zusatz), DATA_DIR: tempDataDir() }),
    stdio: [STDIN_FUER_ELTERNWAECHTER, "pipe", "pipe"],
  });
  const ausgabe = { text: "" };
  const ereignisse = new EventEmitter();
  const beendet = new Promise((fertig) => kind.once("exit", fertig));
  kind.once("close", () => ereignisse.emit("aenderung", "ende"));
  const bereit = new Promise((fertig) => {
    for (const strom of [kind.stdout, kind.stderr]) {
      strom.on("data", (teil) => {
        ausgabe.text += teil;
        if (LAEUFT_AUF.test(ausgabe.text)) fertig(true);
        ereignisse.emit("aenderung", "ausgabe");
      });
    }
    void beendet.then(() => fertig(false));
  });
  t.after(async () => {
    if (kind.exitCode === null && kind.signalCode === null) {
      kind.kill("SIGCONT");
      kind.kill("SIGTERM");
    }
    await beendet;
  });
  return {
    child: kind,
    ereignisse,
    ausgabe: () => ausgabe.text,
    bereit,
    anhalten: () => kind.kill("SIGSTOP"),
    fortsetzen: () => kind.kill("SIGCONT"),
  };
}

export const starteHermesNebenher = (t, adresse, umgebungen) =>
  umgebungen.map((zusatz) => starteNebenher(t, adresse, zusatz));

const nebenherBeendet = (instanz) => instanz.child.exitCode !== null || instanz.child.signalCode !== null;

function nebenherEndeFehler({ child, ausgabe }) {
  return new Error(
    `Instanz beendet (code ${child.exitCode}, Signal ${child.signalCode}), bevor die Bedingung erfuellt war. Letzte Ausgabe:\n${ausgabe()}`,
  );
}

export function nebenherBis(t, { instanzen, quellen = [] }, bedingung) {
  const alleQuellen = [...quellen, ...instanzen.map((instanz) => instanz.ereignisse)];
  return warteBis(t, { quellen: alleQuellen }, async () => {
    const beendet = instanzen.find(nebenherBeendet);
    if (beendet) throw nebenherEndeFehler(beendet);
    return bedingung();
  });
}

export async function leseAnrufBis(lies, callId, fristMs = SQL_FRIST_MS) {
  const start = Date.now();
  for (;;) {
    const rows = await lies();
    if (rows[0]) return { streamToken: rows[0].stream_token, from: rows[0].from_e164 };
    assert.ok(Date.now() - start < fristMs, `Zeile des Anrufs ${callId} nach ${Date.now() - start} ms nicht lesbar`);
    await echtWarten(SQL_TAKT_MS);
  }
}

export function postgresVorhanden() {
  if (process.env[POSTGRES_VARIABLE]) return true;
  assert.ok(
    !process.env.CI,
    `${POSTGRES_VARIABLE} fehlt unter CI: der Test darf nicht still entfallen`,
  );
  return false;
}

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

async function seedeBootstrapMandant(sql) {
  await sql(`UPDATE tenant SET owner_name = $2, first_name = $3 WHERE id = $1`, [
    BOOTSTRAP_TENANT_ID,
    `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`,
    OWNER_TEST_FIRST_NAME,
  ]);
  const { rowCount } = await sql(
    `UPDATE number SET provider_agent_phone_number_id = $2 WHERE tenant_id = $1`,
    [BOOTSTRAP_TENANT_ID, REGISTRIERUNG],
  );
  assert.equal(rowCount, 1, "der Bootstrap-Mandant hat genau eine Nummer zum Seeden");
}

export async function mitHermesAufPostgres(t, { env = {}, mandantGepinnt, aenderungen: gewuenscht }, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const anbieter = await starteAnrufstartAttrappe(gewuenscht ? { t } : {});
  const starte = (warten) => starteMitWarten({ db, anbieter, env: mitPinnung(env, mandantGepinnt), warten });
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  let srv = await starte();
  let aenderungen;
  try {
    await srv.stop();
    await seedeBootstrapMandant(sql);
    aenderungen = await quelleWennGewuenscht(t, db, gewuenscht);
    srv = await starte(aenderungen && { aenderungen });
    return await lauf({ srv, anbieter, db, sql, ...mitQuelle(aenderungen, () => ({ srv, anbieter })) });
  } finally {
    await srv.stop();
    await anbieter.schliessen();
    await aenderungen?.schliessen();
    await verwaltung.end();
  }
}

export async function mitZweiHermesAufPostgres(t, { env = {}, mandantGepinnt, aenderungen: gewuenscht }, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const anbieter = await starteAnrufstartAttrappe(gewuenscht ? { t } : {});
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  const gestartet = [];
  const warten = {};
  const starte = async () => {
    const instanz = await starteMitWarten({ db, anbieter, env: mitPinnung(env, mandantGepinnt), warten });
    gestartet.push(instanz);
    return instanz;
  };
  try {
    await (await starte()).stop();
    await seedeBootstrapMandant(sql);
    warten.aenderungen = await quelleWennGewuenscht(t, db, gewuenscht);
    const a = await starte();
    const b = await starte();
    const quelle = warten.aenderungen ? { aenderungen: warten.aenderungen } : {};
    return await lauf({ a, b, starte, anbieter, db, sql, ...quelle });
  } catch (fehler) {
    gibInstanzAusgabeAus(gestartet);
    throw fehler;
  } finally {
    await Promise.all(gestartet.map((instanz) => instanz.stop()));
    await anbieter.schliessen();
    await warten.aenderungen?.schliessen();
    await verwaltung.end();
  }
}

export async function zeilenBis(lies, genug, fristMs = SQL_FRIST_MS) {
  const start = Date.now();
  const ende = start + fristMs;
  let zeilen = await lies();
  while (!genug(zeilen)) {
    if (Date.now() >= ende) throw new Error(fristAblaufMeldung(zeilen, Date.now() - start));
    await echtWarten(SQL_TAKT_MS);
    zeilen = await lies();
  }
  return zeilen;
}

export async function bisEreignis(lies, genug, { signal } = {}) {
  let stand = await lies();
  while (!genug(stand)) {
    if (signal?.aborted) throw new Error(`Abgebrochen, zuletzt gelesen: ${JSON.stringify(stand)}`);
    await echtWarten(SQL_TAKT_MS);
    stand = await lies();
  }
  return stand;
}

export async function logBis(srv, muster, { signal } = {}) {
  await bisEreignis(
    () => srv.stdout,
    (ausgabe) => muster.test(ausgabe),
    { signal },
  );
}

function zeilenMitKontext({ t, aenderungen }, lies, genug) {
  assert.ok(aenderungen, "Testaufbau: Warten mit Kontext braucht die Quelle aenderungen");
  return warteBis(t, { quellen: [aenderungen] }, async () => {
    const zeilen = await lies();
    return genug(zeilen) ? zeilen : null;
  });
}

const zeilenWarten = (kontext) => (kontext?.t ? (lies, genug) => zeilenMitKontext(kontext, lies, genug) : zeilenBis);

export function anrufeSql(sql, anzahl, kontext) {
  return zeilenWarten(kontext)(
    async () => (await sql(ANRUFE_SQL)).rows,
    (zeilen) => zeilen.length >= anzahl,
  );
}

export function neueAnrufe() {
  let zaehler = 0;
  const ziel = () => `${ZIEL_VORWAHL}${String(++zaehler).padStart(ZIEL_STELLEN, "0")}`;
  const rufeAn = (srv, { to = ziel(), objective = `Auftrag ${to} (${++zaehler})` } = {}) =>
    abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to, objective, opening_sentence: satzAusAuftrag(objective) }),
    });
  return { ziel, rufeAn };
}

async function starteLauf(db, env, warten) {
  const anbieter = await starteAnrufstartAttrappe(warten ? { t: warten.t } : {});
  const srv = await starteMitWarten({ db, anbieter, env, warten });
  return { srv, anbieter };
}

const wartenFuer = (t, aenderungen) => (aenderungen ? { t, aenderungen } : undefined);

async function beendeLauf({ srv, anbieter }) {
  if (srv.child.exitCode === null && srv.child.signalCode === null) await srv.stop();
  await anbieter.schliessen();
}

async function beendeHart({ srv, anbieter }) {
  const beendet = new Promise((resolve) => srv.child.once("exit", resolve));
  srv.child.kill("SIGKILL");
  await beendet;
  await anbieter.schliessen();
}

export async function mitHermesAufPostgresHartNeustartbar(t, { env = {}, aenderungen: gewuenscht }, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  let aktuell = await starteLauf(db, env);
  let aenderungen;
  try {
    await beendeLauf(aktuell);
    await seedeBootstrapMandant(sql);
    aenderungen = await quelleWennGewuenscht(t, db, gewuenscht);
    const warten = wartenFuer(t, aenderungen);
    aktuell = await starteLauf(db, env, warten);
    const neustartHart = async () => {
      await beendeHart(aktuell);
      aktuell = await starteLauf(db, env, warten);
      return aktuell;
    };
    return await lauf({ ...aktuell, db, sql, neustartHart, ...mitQuelle(aenderungen, () => aktuell) });
  } finally {
    await beendeLauf(aktuell);
    await aenderungen?.schliessen();
    await verwaltung.end();
  }
}

const CENT_JE_EURO = 100;
const ANRUF_AN_SQL =
  "SELECT id, status, failure_reason, elevenlabs_conversation_id AS konversation FROM call WHERE to_e164 = $1";
const VERBRAUCH_SQL = `INSERT INTO usage (tenant_id, cost_eur) VALUES ($1, $2)
  ON CONFLICT (tenant_id) DO UPDATE SET cost_eur = EXCLUDED.cost_eur`;
const LAUFENDER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164,
  to_e164, goal, started_at, answered_at, max_duration_s)
  VALUES ($1, $2, $3, 'outbound', 'active', (SELECT e164 FROM number WHERE tenant_id = $2), $4, $5, $6, $6, $7)`;

export function rufeAnMit(srv, auftrag) {
  const koerper = { objective: `Auftrag ${auftrag.to}`, ...auftrag };
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ opening_sentence: satzAusAuftrag(koerper.objective, koerper.language), ...koerper }),
  });
}

export async function anrufAnBis(sql, { ziel, genug, fristMs = SQL_FRIST_MS, t, aenderungen }) {
  if (t) {
    assert.ok(aenderungen, "Testaufbau: anrufAnBis mit t braucht die Quelle aenderungen");
    return warteBis(t, { quellen: [aenderungen] }, async () => {
      const [stand] = (await sql(ANRUF_AN_SQL, [ziel])).rows;
      return stand && genug(stand) ? stand : null;
    });
  }
  const start = Date.now();
  const ende = start + fristMs;
  let [anruf] = (await sql(ANRUF_AN_SQL, [ziel])).rows;
  while (!anruf || !genug(anruf)) {
    assert.ok(
      Date.now() < ende,
      `Anruf an ${ziel} per SQL nach ${Date.now() - start} ms nicht erreicht: ${JSON.stringify(anruf)}\n${instanzAusgabeText()}${attrappenFehlerText()}`,
    );
    await echtWarten(SQL_TAKT_MS);
    [anruf] = (await sql(ANRUF_AN_SQL, [ziel])).rows;
  }
  return anruf;
}

export async function anrufAnBisEreignis(sql, { ziel, genug, signal }) {
  const anruf = await bisEreignis(
    async () => (await sql(ANRUF_AN_SQL, [ziel])).rows[0],
    (stand) => Boolean(stand) && genug(stand),
    { signal },
  );
  return anruf;
}

const FRIST_FAELLIG_SQL = `UPDATE call SET frist_hoechstdauer_at = now() - interval '1 second'
  WHERE to_e164 = $1 AND status = 'active' AND frist_hoechstdauer_at IS NOT NULL RETURNING id`;

export async function hoechstdauerFaellig(sql, ziel, kontext) {
  await zeilenWarten(kontext)(async () => (await sql(FRIST_FAELLIG_SQL, [ziel])).rows, (zeilen) => zeilen.length === 1);
}

export async function seedeVerbrauch(sql, cent) {
  await sql(VERBRAUCH_SQL, [BOOTSTRAP_TENANT_ID, cent / CENT_JE_EURO]);
}

export async function seedeLaufendenAnruf(sql, { ziel, laeuftSeitMs, maxDurationS }) {
  const beginn = new Date(Date.now() - laeuftSeitMs).toISOString();
  const parameter = ["call_pg_laufend", BOOTSTRAP_TENANT_ID, "tok_pg_laufend", ziel];
  await sql(LAUFENDER_ANRUF_SQL, [...parameter, `Laufender Anruf ${ziel}`, beginn, maxDurationS]);
}

export async function mitHermesAufPostgresGeseedet(t, { env = {}, seed, aenderungen: gewuenscht }, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  let aktuell = await starteLauf(db, env);
  let aenderungen;
  const starteNach = async (vorbereitung) => {
    await vorbereitung(sql);
    if (gewuenscht) aenderungen ??= await postgresAenderungen(t, db.adresse);
    aktuell = await starteLauf(db, env, wartenFuer(t, aenderungen));
    return aktuell;
  };
  try {
    await beendeLauf(aktuell);
    await seedeBootstrapMandant(sql);
    await starteNach(seed);
    const neustartHartNach = async (zwischendurch) => {
      await beendeHart(aktuell);
      return starteNach(zwischendurch);
    };
    return await lauf({ ...aktuell, sql, neustartHartNach, ...mitQuelle(aenderungen, () => aktuell) });
  } finally {
    await beendeLauf(aktuell);
    await aenderungen?.schliessen();
    await verwaltung.end();
  }
}

const GESPRAECH_DAUER_S = 30;
const MANDANT_PROFIL = JSON.stringify({ allowConsult: true, maxCallsPerHour: null });
const ZEILEN_SQL = "SELECT role, text FROM transcript_segment WHERE call_id = $1 ORDER BY id";

export async function starteAttrappeMitGespraechsende(optionen = {}) {
  const anbieter = await starteAnrufstartAttrappe(optionen);
  const beendete = new Map();
  const vorgeschaltet = await starteAttrappe((req, res) => {
    let roh = "";
    req.on("data", (stueck) => (roh += stueck));
    req.on("end", async () => {
      const konversation = req.url.split("/").pop();
      const zeilen = req.method === "GET" ? beendete.get(konversation) : null;
      const antwort = zeilen
        ? Response.json({
            conversation_id: konversation,
            status: "done",
            transcript: zeilen,
            analysis: null,
            metadata: { call_duration_secs: GESPRAECH_DAUER_S, error: null },
          })
        : await abrufMitFrist(anbieter.url + req.url, {
            method: req.method,
            body: req.method === "POST" ? roh : undefined,
          });
      res.writeHead(antwort.status, { "content-type": "application/json" });
      res.end(await antwort.text());
    });
  });
  return {
    ...anbieter,
    url: vorgeschaltet.url,
    beendeGespraech: (konversation, zeilen) => {
      beendete.set(konversation, zeilen);
      return anbieter.legtAuf(konversation);
    },
    schliessen: async () => {
      await vorgeschaltet.close();
      await anbieter.schliessen();
    },
  };
}

export async function seedeMandant(sql, { id, sub, e164, privateNumber = null }) {
  await sql(
    `INSERT INTO tenant (id, status, owner_name, first_name, kyc_level, private_number)
     VALUES ($1, 'active', 'Mandant Test', 'Mandant', 'card', $2)`,
    [id, privateNumber],
  );
  await sql(
    `INSERT INTO number (id, tenant_id, e164, provider, status, provider_agent_phone_number_id)
     VALUES ($1 || '_nr', $1, $2, 'telnyx', 'active', $3)`,
    [id, e164, REGISTRIERUNG],
  );
  await sql(`INSERT INTO account (sub, email, tenant_id) VALUES ($2, $2 || '@test.invalid', $1)`, [
    id,
    sub,
  ]);
  await sql(`INSERT INTO profile (tenant_id, data) VALUES ($1, $2)`, [id, MANDANT_PROFIL]);
}

export function mandantenAbruf(srv, sub) {
  const abruf = (pfad, optionen = {}) =>
    abrufMitFrist(`${srv.localUrl}${pfad}`, {
      ...optionen,
      headers: { "Content-Type": "application/json", "X-Internal-Identity": sub },
    });
  return {
    rufeAn: (to) =>
      abruf("/api/calls", {
        method: "POST",
        body: JSON.stringify({ to, objective: `Auftrag ${to}`, opening_sentence: satzAusAuftrag(`Auftrag ${to}`) }),
      }),
    hole: (pfad) => abruf(pfad),
    sende: (pfad) => abruf(pfad, { method: "POST", body: "{}" }),
  };
}

export function transkriptSql(sql, anruf, anzahlOderWarten) {
  const { anzahl, ...kontext } = typeof anzahlOderWarten === "number" ? { anzahl: anzahlOderWarten } : anzahlOderWarten;
  return zeilenWarten(kontext)(
    async () => (await sql(ZEILEN_SQL, [anruf.id])).rows,
    (zeilen) => zeilen.length >= anzahl,
  );
}

async function starteLaufMitGespraechsende(db, env, warten) {
  const anbieter = await starteAttrappeMitGespraechsende(warten ? { t: warten.t } : {});
  const srv = await starteMitWarten({ db, anbieter, env, warten });
  return { srv, anbieter };
}

export async function mitHermesAufPostgresMitMandanten(t, { env: zusatz = {}, mandanten, aenderungen: gewuenscht }, lauf) {
  const env = {
    ELEVENLABS_INBOUND_TENANT_IDS: [BOOTSTRAP_TENANT_ID, ...mandanten.map((mandant) => mandant.id)].join(","),
    ...zusatz,
  };
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  let aktuell = await starteLaufMitGespraechsende(db, env);
  let aenderungen;
  try {
    await beendeLauf(aktuell);
    for (const mandant of mandanten) await seedeMandant(sql, mandant);
    aenderungen = await quelleWennGewuenscht(t, db, gewuenscht);
    const warten = wartenFuer(t, aenderungen);
    aktuell = await starteLaufMitGespraechsende(db, env, warten);
    const neustartHart = async () => {
      await beendeHart(aktuell);
      aktuell = await starteLaufMitGespraechsende(db, env, warten);
      return aktuell;
    };
    return await lauf({ ...aktuell, sql, neustartHart, ...mitQuelle(aenderungen, () => aktuell) });
  } finally {
    await beendeLauf(aktuell);
    await aenderungen?.schliessen();
    await verwaltung.end();
  }
}

const FREMDE_VERBINDUNGEN_SQL = `SELECT pid FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid()`;
const TRENNEN_SQL = `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid()`;

function setzeZugang(db, erlaubt) {
  const datenbank = new URL(db.adresse).pathname.slice(1);
  return mitVerbindung(process.env[POSTGRES_VARIABLE], (verwaltung) =>
    verwaltung.query(`ALTER DATABASE ${datenbank} ALLOW_CONNECTIONS ${erlaubt}`),
  );
}

async function rolleKommtNichtRein(db) {
  const versuch = new pg.Client({ connectionString: db.adresse });
  await assert.rejects(
    versuch.connect(),
    /not currently accepting connections/,
    "nach der Sperre kommt die Rolle nicht mehr in die Datenbank",
  );
}

export async function sperreDatenbank(sql, db) {
  await setzeZugang(db, false);
  await sql(TRENNEN_SQL);
  await zeilenBis(
    async () => (await sql(FREMDE_VERBINDUNGEN_SQL)).rows,
    (zeilen) => zeilen.length === 0,
  );
  await rolleKommtNichtRein(db);
}

export function gibDatenbankFrei(db) {
  return setzeZugang(db, true);
}

export const ANRUF_SPERREN_SQL = `SELECT count(*)::int AS anzahl FROM pg_locks
  WHERE locktype = 'advisory' AND classid = ${ANRUF_SPERRE_NAMENSRAUM}
  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;

function gibInstanzAusgabeAus(instanzen) {
  instanzen.forEach((instanz, index) => {
    console.log(`--- Ausgabe Instanz ${index + 1} ---`);
    console.log(instanz.stdout);
  });
}

const FRIST_GESPEICHERT_SQL = `SELECT id FROM call
  WHERE to_e164 = $1 AND status = 'active' AND frist_hoechstdauer_at IS NOT NULL`;

const VORSPANN_ABGESPIELT_SQL = `SELECT v.call_id FROM vorspann_zustand v JOIN call c ON c.id = v.call_id
  WHERE c.to_e164 = $1 AND v.stand ? 'WIEDERGABE'`;

export async function vorspannAbgespielt(sql, ziel, kontext) {
  await zeilenWarten(kontext)(async () => (await sql(VORSPANN_ABGESPIELT_SQL, [ziel])).rows, (zeilen) => zeilen.length === 1);
}

export async function hoechstdauerGespeichert(sql, ziel, kontext) {
  await zeilenWarten(kontext)(async () => (await sql(FRIST_GESPEICHERT_SQL, [ziel])).rows, (zeilen) => zeilen.length === 1);
}

afterEach((t) => {
  const ausgabe = entnimmAufgehobeneAusgaben();
  if (!t.passed) console.log(ausgabe);
});
