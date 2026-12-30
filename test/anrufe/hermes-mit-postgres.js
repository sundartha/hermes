import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { afterEach } from "node:test";
import pg from "pg";

import { ANRUF_SPERRE_NAMENSRAUM } from "../../src/begriffe/speicher.ts";
import { entnimmAufgehobeneAusgaben, hebeAusgabenAuf, warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { BASE_ENV, OWNER_TEST_FIRST_NAME, OWNER_TEST_LAST_NAME, ROOT, startServer, startServerExpectExit, tempDataDir } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { pgSpeicherUmgebung, pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { STDIN_FUER_ELTERNWAECHTER } from "../gemeinsam/elternwaechter.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { saeeFestePreisliste } from "../gemeinsam/preisliste-saat.js";
import { uhrDesKindes } from "../gemeinsam/kind-fragen.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { starteAnrufstartAttrappe } from "./elevenlabs-anrufstart-attrappe.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { starteAttrappe } from "./attrappen-server.js";

const TRENNEN_JE_RUNDE_MS = 1_000;
const ZIEL_VORWAHL = "+4915112340";
const ZIEL_STELLEN = 3;
const ANRUFE_SQL = "SELECT id, status, failure_reason, to_e164 FROM call ORDER BY seq";
const REGISTRIERUNG = "phnum_pg_seed";
const KONTINGENT = Object.freeze(kontingentSaat());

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
const AENDERUNG_FUNKTION_SQL = `CREATE OR REPLACE FUNCTION ${AENDERUNG_KANAL}() RETURNS trigger LANGUAGE plpgsql AS $f$
  BEGIN PERFORM pg_notify('${AENDERUNG_KANAL}', TG_TABLE_NAME); RETURN NULL; END $f$`;

const jeTabelleEineTransaktion = (befehle) => `DO $d$ DECLARE tabelle text; BEGIN
  FOR tabelle IN SELECT tablename FROM pg_tables WHERE schemaname = current_schema() LOOP
    ${befehle.map((befehl) => `EXECUTE format('${befehl}', tabelle);`).join("\n    ")}
    COMMIT;
  END LOOP; END $d$`;

const AENDERUNG_TRIGGER_SQL = jeTabelleEineTransaktion([
  `CREATE OR REPLACE TRIGGER ${AENDERUNG_KANAL}_zeile AFTER INSERT OR UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION ${AENDERUNG_KANAL}()`,
  `CREATE OR REPLACE TRIGGER ${AENDERUNG_KANAL}_leeren AFTER TRUNCATE ON %I
      FOR EACH STATEMENT EXECUTE FUNCTION ${AENDERUNG_KANAL}()`,
]);
export const AENDERUNGEN_DER_WARTESCHLANGE_MELDEN_SQL = `CREATE TRIGGER ${AENDERUNG_KANAL}_zeile AFTER INSERT OR UPDATE OR DELETE ON pgboss.job
  FOR EACH ROW EXECUTE FUNCTION ${AENDERUNG_KANAL}()`;
const AENDERUNG_TRIGGER_WEG_SQL = jeTabelleEineTransaktion([
  `DROP TRIGGER IF EXISTS ${AENDERUNG_KANAL}_zeile ON %I`,
  `DROP TRIGGER IF EXISTS ${AENDERUNG_KANAL}_leeren ON %I`,
]);

export async function entfernePostgresAenderungen(adresse) {
  await mitVerbindung(adminAdresse(adresse), async (verwaltung) => {
    await verwaltung.query(AENDERUNG_TRIGGER_WEG_SQL);
    await verwaltung.query(`DROP FUNCTION ${AENDERUNG_KANAL}()`);
  });
}

export async function postgresAenderungen(t, adresse) {
  const ziel = adminAdresse(adresse);
  await mitVerbindung(ziel, async (verwaltung) => {
    await verwaltung.query(AENDERUNG_FUNKTION_SQL);
    await verwaltung.query(AENDERUNG_TRIGGER_SQL);
  });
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

const OHNE_KONTEXT = "braucht den Testkontext t mit t.signal: die Zeitgrenze des Tests ist die einzige Frist";

function verlangeKontext(name, kontext) {
  if (!kontext?.t?.signal) throw new Error(`${name} ${OHNE_KONTEXT}`);
  return kontext;
}

function leseAnrufMitKontext({ db, srv, aenderungen }, callId, kontext) {
  if (!kontext?.signal || !aenderungen) throw new Error(`leseAnruf fuer ${callId} ${OHNE_KONTEXT} und die Quelle aenderungen`);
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

const mitQuelle = (aenderungen, aktuell) => ({ aenderungen, warteBis: einzelnWarten(aenderungen, aktuell) });

const anbieterQuellen = new Map();

function anbieterQuelle(t, db) {
  if (!anbieterQuellen.has(db.adresse)) {
    const quelle = postgresAenderungen(t, db.adresse);
    anbieterQuellen.set(db.adresse, quelle);
    t.after(() => anbieterQuellen.delete(db.adresse));
  }
  return anbieterQuellen.get(db.adresse);
}

export const mitKontext = (db, kontext) => ({ ...db, t: kontext });

export async function starteAnAnbieter(db, anbieter, env) {
  if (!db.t?.signal) throw new Error(`starteAnAnbieter ${OHNE_KONTEXT} (Feld t im ersten Argument)`);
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
    leseAnruf: (callId, kontext) => leseAnrufMitKontext({ db, srv, aenderungen: warten?.aenderungen }, callId, kontext),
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
    stdio: [STDIN_FUER_ELTERNWAECHTER, "pipe", "pipe", "ipc"],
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
    uhr: uhrDesKindes(kind),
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

export function postgresVorhanden() {
  if (process.env[POSTGRES_VARIABLE]) return true;
  assert.ok(
    !process.env.CI,
    `${POSTGRES_VARIABLE} fehlt unter CI: der Test darf nicht still entfallen`,
  );
  return false;
}

export function adminAdresse(rollenAdresse) {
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

export async function mitHermesAufPostgres(t, { env = {}, mandantGepinnt }, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const anbieter = await starteAnrufstartAttrappe({ t });
  const starte = (warten) => starteMitWarten({ db, anbieter, env: mitPinnung(env, mandantGepinnt), warten });
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  let srv = await starte();
  let aenderungen;
  try {
    await srv.stop();
    await seedeBootstrapMandant(sql);
    aenderungen = await postgresAenderungen(t, db.adresse);
    srv = await starte({ aenderungen });
    return await lauf({ srv, anbieter, db, sql, ...mitQuelle(aenderungen, () => ({ srv, anbieter })) });
  } finally {
    await srv.stop();
    await anbieter.schliessen();
    await aenderungen?.schliessen();
    await verwaltung.end();
  }
}

export async function mitZweiHermesAufPostgres(t, { env = {}, envJeInstanz = [{}, {}], mandantGepinnt, startantwort, gespraechsantwort }, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const anbieter = await starteAnrufstartAttrappe({ t, startantwort, gespraechsantwort });
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  const gestartet = [];
  const warten = {};
  const starte = async (eigeneEnv) => {
    const instanz = await starteMitWarten({ db, anbieter, env: mitPinnung({ ...env, ...eigeneEnv }, mandantGepinnt), warten });
    gestartet.push(instanz);
    return instanz;
  };
  try {
    await (await starte()).stop();
    await seedeBootstrapMandant(sql);
    warten.aenderungen = await postgresAenderungen(t, db.adresse);
    const a = await starte(envJeInstanz[0]);
    const b = await starte(envJeInstanz[1]);
    return await lauf({ a, b, starte, anbieter, db, sql, aenderungen: warten.aenderungen });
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

function zeilenMitKontext({ t, aenderungen }, lies, genug) {
  assert.ok(aenderungen, "Testaufbau: Warten mit Kontext braucht die Quelle aenderungen");
  return warteBis(t, { quellen: [aenderungen] }, async () => {
    const zeilen = await lies();
    return genug(zeilen) ? zeilen : null;
  });
}

export async function anrufeSql(sql, anzahl, kontext) {
  return zeilenMitKontext(
    verlangeKontext("anrufeSql", kontext),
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
  const anbieter = await starteAnrufstartAttrappe({ t: warten.t });
  const srv = await starteMitWarten({ db, anbieter, env, warten });
  return { srv, anbieter };
}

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

export async function mitHermesAufPostgresHartNeustartbar(t, { env = {} }, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  let aktuell = await starteLauf(db, env, { t });
  let aenderungen;
  try {
    await beendeLauf(aktuell);
    await seedeBootstrapMandant(sql);
    aenderungen = await postgresAenderungen(t, db.adresse);
    const warten = { t, aenderungen };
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

const ANRUF_AN_SQL =
  "SELECT id, status, failure_reason, elevenlabs_conversation_id AS konversation FROM call WHERE to_e164 = $1";

export function rufeAnMit(srv, auftrag) {
  const koerper = { objective: `Auftrag ${auftrag.to}`, ...auftrag };
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ opening_sentence: satzAusAuftrag(koerper.objective, koerper.language), ...koerper }),
  });
}

export async function anrufAnBis(sql, { ziel, genug, ...kontext }) {
  const { t, aenderungen } = verlangeKontext("anrufAnBis", kontext);
  assert.ok(aenderungen, "Testaufbau: anrufAnBis mit t braucht die Quelle aenderungen");
  return warteBis(t, { quellen: [aenderungen] }, async () => {
    const [stand] = (await sql(ANRUF_AN_SQL, [ziel])).rows;
    return stand && genug(stand) ? stand : null;
  });
}

const FRIST_FAELLIG_SQL = `UPDATE anruf_frist f SET faellig_um = now() - interval '1 second'
  FROM call c WHERE c.id = f.call_id AND f.art = 'hoechstdauer' AND c.to_e164 = $1 AND c.status = 'active' RETURNING f.call_id AS id`;

export async function hoechstdauerFaellig(sql, ziel, kontext) {
  await zeilenMitKontext(verlangeKontext("hoechstdauerFaellig", kontext), async () => (await sql(FRIST_FAELLIG_SQL, [ziel])).rows, (zeilen) => zeilen.length === 1);
}

export async function mitHermesAufPostgresGeseedet(t, { env = {}, seed }, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  let aktuell = await starteLauf(db, env, { t });
  let aenderungen;
  const starteNach = async (vorbereitung) => {
    await vorbereitung(sql);
    aenderungen ??= await postgresAenderungen(t, db.adresse);
    aktuell = await starteLauf(db, env, { t, aenderungen });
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

export async function seedeMandant(
  sql,
  {
    id,
    sub,
    e164,
    privateNumber = null,
    stripePlanSlug = KONTINGENT.stripePlanSlug,
    stripeCurrentPeriodStart = KONTINGENT.stripeCurrentPeriodStart,
  },
) {
  await sql(
    `INSERT INTO tenant (id, status, owner_name, first_name, kyc_level, private_number,
       stripe_plan_slug, stripe_current_period_start)
     VALUES ($1, 'active', 'Mandant Test', 'Mandant', 'card', $2, $3, $4)`,
    [id, privateNumber, stripePlanSlug, stripeCurrentPeriodStart],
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
  await saeeFestePreisliste(sql);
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

export async function transkriptSql(sql, anruf, warten) {
  const { anzahl, ...kontext } = verlangeKontext("transkriptSql", warten);
  return zeilenMitKontext(
    kontext,
    async () => (await sql(ZEILEN_SQL, [anruf.id])).rows,
    (zeilen) => zeilen.length >= anzahl,
  );
}

async function starteLaufMitGespraechsende(db, env, warten) {
  const anbieter = await starteAttrappeMitGespraechsende({ t: warten.t });
  const srv = await starteMitWarten({ db, anbieter, env, warten });
  return { srv, anbieter };
}

const GROSSZUEGIGE_ZUGRIFFSFRIST_MS = "10000";

export async function mitHermesAufPostgresMitMandanten(t, { env: zusatz = {}, mandanten }, lauf) {
  const env = {
    ELEVENLABS_INBOUND_TENANT_IDS: [BOOTSTRAP_TENANT_ID, ...mandanten.map((mandant) => mandant.id)].join(","),
    WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS: GROSSZUEGIGE_ZUGRIFFSFRIST_MS,
    ...zusatz,
  };
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  let aktuell = await starteLaufMitGespraechsende(db, env, { t });
  let aenderungen;
  try {
    await beendeLauf(aktuell);
    for (const mandant of mandanten) await seedeMandant(sql, mandant);
    aenderungen = await postgresAenderungen(t, db.adresse);
    const warten = { t, aenderungen };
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

const TRENNEN_SQL = `SELECT pid, pg_terminate_backend(pid, $1) AS beendet FROM pg_stat_activity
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

async function trenneAlleSitzungen(sql) {
  let offen = [];
  await warteAuf(
    () => `Ende der Datenbanksitzungen, noch offen: ${JSON.stringify(offen)}`,
    async (abbruch) => {
      do {
        abbruch.throwIfAborted();
        const { rows } = await sql(TRENNEN_SQL, [TRENNEN_JE_RUNDE_MS]);
        offen = rows.filter((zeile) => !zeile.beendet);
      } while (offen.length > 0);
    },
  );
}

export async function sperreDatenbank(sql, db) {
  await setzeZugang(db, false);
  await trenneAlleSitzungen(sql);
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

const FRIST_GESPEICHERT_SQL = `SELECT c.id FROM call c JOIN anruf_frist f ON f.call_id = c.id AND f.art = 'hoechstdauer'
  WHERE c.to_e164 = $1 AND c.status = 'active'`;

const VORSPANN_ABGESPIELT_SQL = `SELECT v.call_id FROM vorspann_zustand v JOIN call c ON c.id = v.call_id
  WHERE c.to_e164 = $1 AND v.stand ? 'WIEDERGABE'`;

export async function vorspannAbgespielt(sql, ziel, kontext) {
  await zeilenMitKontext(verlangeKontext("vorspannAbgespielt", kontext), async () => (await sql(VORSPANN_ABGESPIELT_SQL, [ziel])).rows, (zeilen) => zeilen.length === 1);
}

export async function hoechstdauerGespeichert(sql, ziel, kontext) {
  await zeilenMitKontext(verlangeKontext("hoechstdauerGespeichert", kontext), async () => (await sql(FRIST_GESPEICHERT_SQL, [ziel])).rows, (zeilen) => zeilen.length === 1);
}

afterEach((t) => {
  const ausgabe = entnimmAufgehobeneAusgaben();
  if (!t.passed) console.log(ausgabe);
});
