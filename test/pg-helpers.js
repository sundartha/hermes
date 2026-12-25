import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as pgSpeicher from "../src/store/pg.js";
import { makePgStore, BOOTSTRAP_TENANT_ID } from "../src/store/pg.js";
import { macheSpeicherSperre } from "../src/store/pg.js";
import { applySchema, schemaDdl } from "../src/db/migrate.js";
import { migrate } from "../src/db/migrate.js";
import { laufendeAusgaben, warteAuf } from "./gemeinsam/instanz-ausgabe.js";
import { frageKind, uhrDesKindes } from "./gemeinsam/kind-fragen.js";
import { aufraeumenVormerken, neuePglite, vorlage } from "./pglite-helfer.js";

const AUSGABE_LETZTE_ZEILEN = 30;

function letzteZeilen(ausgabe) {
  const text = ausgabe?.() ?? "";
  return text.split("\n").slice(-AUSGABE_LETZTE_ZEILEN).join("\n");
}

const kindLaeuftNicht = (kind) => kind.exitCode !== null || kind.signalCode !== null;

function kindEndeFehler(kind, ausgabe) {
  const signal = kind.signalCode ? `, Signal ${kind.signalCode}` : "";
  return new Error(`Kindprozess beendet (code ${kind.exitCode}${signal}), bevor die Bedingung erfuellt war. Letzte Ausgabe:\n${letzteZeilen(ausgabe)}`);
}

export async function warteBis(t, { quellen = [], kind, ausgabe } = {}, bedingung) {
  const signal = t?.signal;
  if (!signal) throw new Error("warteBis braucht den Testkontext t mit t.signal: die Zeitgrenze des Tests ist die einzige Frist");
  const lauf = { zuletzt: undefined, laeuft: false, nochmal: false, fertig: false };
  const stand = () => `zuletzt gelesen: ${JSON.stringify(lauf.zuletzt)}`;
  const arbeit = (abbruch) => new Promise((resolve, reject) => {
    const beiAenderung = () => void pruefen();
    const beimAbbruch = () => beenden(new Error(`Bedingung bis zur Zeitgrenze des Tests nicht erfuellt; ${stand()}`));
    const beimEnde = () => beenden(kindEndeFehler(kind, ausgabe));
    function beenden(fehler, wert) {
      if (lauf.fertig) return;
      lauf.fertig = true;
      for (const quelle of quellen) quelle.off("aenderung", beiAenderung);
      abbruch.removeEventListener("abort", beimAbbruch);
      kind?.off("close", beimEnde);
      if (fehler) reject(fehler);
      else resolve(wert);
    }
    async function pruefen() {
      if (lauf.fertig) return;
      if (lauf.laeuft) {
        lauf.nochmal = true;
        return;
      }
      lauf.laeuft = true;
      try {
        do {
          lauf.nochmal = false;
          lauf.zuletzt = await bedingung();
          if (lauf.zuletzt) return beenden(null, lauf.zuletzt);
        } while (lauf.nochmal && !lauf.fertig);
      } catch (fehler) {
        beenden(fehler);
      } finally {
        lauf.laeuft = false;
      }
    }
    if (abbruch.aborted) return beimAbbruch();
    if (kind && kindLaeuftNicht(kind)) return beimEnde();
    abbruch.addEventListener("abort", beimAbbruch, { once: true });
    kind?.once("close", beimEnde);
    for (const quelle of quellen) quelle.on("aenderung", beiAenderung);
    void pruefen();
  });
  return warteAuf(() => `Bedingung, ${stand()}`, arbeit, signal);
}

const ROLLE_OHNE_SUPERUSER = "migrations_rolle";

const datenbankJeSpeicher = new WeakMap();

const SCHLUESSEL_SPALTE = Object.freeze({ tenant: "id", settings: "tenant_id" });
const SPALTE_ABWEICHEND = Object.freeze({ stripeAboZustand: "abo_zustand" });
const SPALTEN_SQL = "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1";

const alsSpalte = (feld) => SPALTE_ABWEICHEND[feld] ?? feld.replace(/[A-Z]/g, (gross) => "_" + gross.toLowerCase());

async function einfuegenFuer(db, tabelle, werte) {
  const { rows } = await db.query(SPALTEN_SQL, [tabelle]);
  const vorhanden = new Set(rows.map((zeile) => zeile.column_name));
  const unbekannt = Object.keys(werte).filter((feld) => !vorhanden.has(alsSpalte(feld)));
  if (unbekannt.length) throw new Error(`legeMandantAn kennt ${unbekannt.join(", ")} nicht (Tabelle ${tabelle})`);
  const spalten = [SCHLUESSEL_SPALTE[tabelle], ...Object.keys(werte).map(alsSpalte)];
  const platzhalter = spalten.map((_, index) => "$" + (index + 1));
  const sql = `INSERT INTO ${tabelle} (${spalten.join(", ")}) VALUES (${platzhalter.join(", ")})`;
  return (tenantId) => db.query(sql, [tenantId, ...Object.values(werte)]);
}

export async function legeMandantAn(speicherOderDb, tenantId, { settings = {}, ...felder } = {}) {
  const db = datenbankJeSpeicher.get(speicherOderDb) ?? speicherOderDb;
  const kundeEinfuegen = await einfuegenFuer(db, "tenant", { status: "active", ...felder });
  const { defaultSettings } = await import("../src/store.js");
  const einstellungenEinfuegen = await einfuegenFuer(db, "settings", { ...defaultSettings(), ...settings });
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
  await kundeEinfuegen(tenantId);
  if (Object.keys(settings).length) await einstellungenEinfuegen(tenantId);
}

let schemaVorlage = null;
function schemaVorlageHolen() {
  schemaVorlage ??= vorlage("schema", applySchema, [schemaDdl(), String(applySchema)]);
  return schemaVorlage;
}

const offeneArbeitJeLaeufer = new WeakMap();

export async function bisDatenbankRuhig(runner) {
  const offen = offeneArbeitJeLaeufer.get(runner);
  if (!offen) throw new Error("bisDatenbankRuhig: Laeufer stammt nicht aus makePgTestStore");
  do {
    await new Promise((weiter) => setImmediate(weiter));
    await Promise.allSettled([...offen]);
  } while (offen.size);
}

export async function makePgTestStore() {
  let store = null;
  const anlegen = aufraeumenVormerken(() => store);
  const db = await anlegen(await schemaVorlageHolen());
  const offen = new Set();
  const runner = {
    withClient: (fn) => {
      const lauf = Promise.resolve(fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }));
      offen.add(lauf);
      const fertig = () => offen.delete(lauf);
      lauf.then(fertig, fertig);
      return lauf;
    },
  };
  offeneArbeitJeLaeufer.set(runner, offen);
  store = makePgStore(runner);
  store.setzeAnrufpause = (an) => store.anrufpauseSetzen(an);
  store.withStoreLock = macheSpeicherSperre();
  await store.init();
  datenbankJeSpeicher.set(store, db);
  return { store, db, runner };
}

const NUMMER_VORGABE = Object.freeze({ provider: "telnyx" });
const auftragVorgabe = ({ numberId }) => ({ kind: "provision_number", status: "queued", idempotencyKey: `provision_${numberId}` });

export async function legeNummernAn(speicherOderDb, { numbers = [], provisioningJobs = [] }) {
  const { fuegeBestandszeileEin } = await import("./gemeinsam/pglite-bestand.js");
  const db = datenbankJeSpeicher.get(speicherOderDb) ?? speicherOderDb;
  for (const tenantId of new Set([...numbers, ...provisioningJobs].map((zeile) => zeile.tenantId)))
    await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active') ON CONFLICT (id) DO NOTHING", [tenantId]);
  const zeilen = [
    ...numbers.map((nummer, index) => ["numbers", index, { ...NUMMER_VORGABE, ...nummer }]),
    ...provisioningJobs.map((auftrag, index) => ["provisioningJobs", index, { ...auftragVorgabe(auftrag), ...auftrag }]),
  ];
  for (const [bereich, index, werte] of zeilen) {
    await db.query("SELECT set_config('app.current_tenant', $1, true)", [werte.tenantId]);
    await fuegeBestandszeileEin(db, bereich, { werte, pfad: `${bereich}.${index}` });
  }
}

export const auftraegeIn = async (db) =>
  (await db.query("SELECT id, status, last_error FROM provisioning_job ORDER BY id")).rows.map((zeile) => ({ id: zeile.id, status: zeile.status, lastError: zeile.last_error }));

export const nummernIn = async (db) => (await db.query("SELECT id, status, e164 FROM number ORDER BY id")).rows.map((zeile) => ({ ...zeile }));

export async function speicherMitNummern(bestand) {
  const { store, db, runner } = await makePgTestStore();
  await legeNummernAn(db, bestand);
  await store.init();
  return { store, db, runner };
}

export async function pgliteAlsRolleOhneSuperuser() {
  const db = await neuePglite();
  await db.exec(
    `CREATE ROLE ${ROLLE_OHNE_SUPERUSER} NOLOGIN NOSUPERUSER NOBYPASSRLS;
     GRANT CREATE ON SCHEMA public TO ${ROLLE_OHNE_SUPERUSER};
     SET ROLE ${ROLLE_OHNE_SUPERUSER};`,
  );
  return { query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) };
}

export const macheRueckfrageSql = (optionen) => pgSpeicher.macheRueckfrageSql(optionen);

export { BOOTSTRAP_TENANT_ID };
export { makePgStore };

export function makePgStoreMitSperre(runner, optionen) {
  const store = makePgStore(runner, optionen);
  store.withStoreLock = macheSpeicherSperre();
  return store;
}

export const schemaErneutAnwenden = (db) =>
  applySchema({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) });

export const schemaMitStartdatenAnlegen = (db) =>
  migrate({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }, BOOTSTRAP_TENANT_ID);

export const migrationenStarten = (db, ordner) =>
  migrate({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }, BOOTSTRAP_TENANT_ID, ordner);

const FASSADE_DATENBANK = "postgres://fassade-pglite.invalid/hermes";

export async function oeffneFassadeAufPglite() {
  const { pgSpeicherKonfiguration } = await import("./gemeinsam/pg-start-umgebung.js");
  const { config } = await import("../src/config.ts");
  Object.assign(config.store, pgSpeicherKonfiguration(FASSADE_DATENBANK));
  const db = await neueHermesDatenbank();
  const { poolAufPglite } = await import("./abrechnung/server-mit-testdatenbank.js");
  poolAufPglite(db);
  const { oeffneSpeicherAn } = await import("./gemeinsam/speicher-oeffnen.js");
  const speicher = await oeffneSpeicherAn(await import("../src/store.js"));
  return { speicher, db };
}

const ABBILD_VARIABLE = "HERMES_PGLITE_ABBILD";
const KIND_ROLLE = "hermes_dienst";
export const HERMES_VERBINDUNGEN = "hermes";

export async function neueHermesDatenbank() {
  const abbildDatei = process.env[ABBILD_VARIABLE];
  if (abbildDatei) {
    const wiederhergestellt = await aufraeumenVormerken()(new Blob([fs.readFileSync(abbildDatei)]));
    await wiederhergestellt.exec(`DROP OWNED BY ${KIND_ROLLE}; DROP ROLE ${KIND_ROLLE};`);
    return wiederhergestellt;
  }
  const anlegen = aufraeumenVormerken();
  const db = await anlegen(await schemaVorlageHolen());
  await migrate({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }, BOOTSTRAP_TENANT_ID);
  return db;
}

const KIND_SKRIPT = "test/gemeinsam/hermes-auf-pglite-kind.js";
const KIND_DATENBANK = "postgres://hermes-pglite.invalid/hermes";
const KIND_FRIST_MS = 120_000;
const GETEILTER_POOL_VARIABLE = "HERMES_PGLITE_POOL_GETEILT";
const STARTZEILE = /Hermes Gateway laeuft auf http:\/\/localhost:\d+/;

async function kindVorbereiten({ env = {}, seed, ownerNumber, poolGeteilt = false, vorStart = [] }) {
  const helfer = await import("./helpers.js");
  const { pgStartUmgebung } = await import("./gemeinsam/pg-start-umgebung.js");
  const { kindUmgebung } = await import("./gemeinsam/kind-umgebung.mjs");
  const { STDIN_FUER_ELTERNWAECHTER } = await import("./gemeinsam/elternwaechter.mjs");
  const { vorspannFuerStart } = await import("./gemeinsam/vorspann-fahrzeug.js");
  const fahrzeug = await vorspannFuerStart(env);
  const ohneStartnummer = ownerNumber === null ? { BOOTSTRAP_E164: "", BOOTSTRAP_PROVIDER: "" } : {};
  const dienst = helfer.elFakeFuerStart(pgStartUmgebung(KIND_DATENBANK, { ...ohneStartnummer, ...fahrzeug.env }));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-pglite-"));
  return {
    fahrzeug,
    dataDir,
    bestand: helfer.ensureOwnerNumber(seed ?? helfer.seedState(), ownerNumber),
    vorStart,
    externeAdresse: helfer.externalIp(),
    optionen: {
      cwd: helfer.ROOT,
      env: kindUmgebung({ ...helfer.BASE_ENV, ...dienst, DATA_DIR: dataDir, ...(poolGeteilt ? { [GETEILTER_POOL_VARIABLE]: "1" } : {}) }),
      stdio: [STDIN_FUER_ELTERNWAECHTER, "pipe", "pipe", "ipc"],
    },
  };
}

async function naechsteMeldung(child, signal) {
  const ende = once(child, "close", { signal }).then(([code]) => ({ art: "fehler", meldung: `Kind-Prozess beendet (code ${code})` }));
  return Promise.race([once(child, "message", { signal }).then(([meldung]) => meldung), ende]);
}

async function kindHochfahren(child, bestand, vorStart = []) {
  const abbruch = new AbortController();
  const signal = AbortSignal.any([abbruch.signal, AbortSignal.timeout(KIND_FRIST_MS)]);
  try {
    let meldung = await naechsteMeldung(child, signal);
    if (meldung.art === "wartet") {
      child.send({ bestand, vorStart });
      meldung = await naechsteMeldung(child, signal);
    }
    if (meldung.art !== "bereit") throw new Error(meldung.meldung);
    return { port: meldung.port, startabfragen: meldung.startabfragen };
  } finally {
    abbruch.abort();
  }
}

async function startzeileAbwarten(ausgabe, ereignisse) {
  const signal = AbortSignal.timeout(KIND_FRIST_MS);
  while (!STARTZEILE.test(ausgabe.text)) await once(ereignisse, "aenderung", { signal });
}

function ausgabeSammeln(child) {
  const ausgabe = { text: "" };
  const ereignisse = new EventEmitter();
  const anhaengen = (teil) => {
    ausgabe.text += teil.toString();
    ereignisse.emit("aenderung", "log");
  };
  child.stdout.on("data", anhaengen);
  child.stderr.on("data", anhaengen);
  child.on("message", (meldung) => {
    if (meldung?.art === "aenderung") ereignisse.emit("aenderung", meldung.quelle);
  });
  return { ausgabe, ereignisse };
}

async function kindBeenden(child, fahrzeug) {
  await fahrzeug.close();
  if (child.exitCode !== null || child.signalCode !== null) return;
  const beendet = once(child, "exit");
  child.kill("SIGTERM");
  await beendet;
}

function laufendesKind({ child, port, startabfragen, vorbereitet, ausgabe, ereignisse }) {
  const { dataDir, fahrzeug, externeAdresse } = vorbereitet;
  return {
    port,
    startabfragen,
    dataDir,
    child,
    localUrl: `http://localhost:${port}`,
    externalUrl: externeAdresse ? `http://${externeAdresse}:${port}` : null,
    vorspannAttrappe: fahrzeug.attrappe,
    ereignisse,
    warteBis: (t, bedingung, weitereQuellen = []) => warteBis(t, { quellen: [ereignisse, ...weitereQuellen], kind: child, ausgabe: () => ausgabe.text }, bedingung),
    get stdout() {
      return ausgabe.text;
    },
    leseSpeicher: () => frageKind(child, { art: "leseSpeicher" }),
    abschlussAbwarten: async () => {
      const { gewartet } = await frageKind(child, { art: "abschlussAbwarten" });
      assert.equal(gewartet, true, "src/server.js stellt die Abrechnungsverfolgung des laufenden Dienstes als Export abrechnungsverfolgung bereit, und abschlussAbwarten wartet auf deren laufende Abrechnungen");
    },
    sql: (text, werte) => frageKind(child, { art: "sql", text, werte }),
    sqlAlsHermes: (mandant, text, werte) => frageKind(child, { art: "sqlAlsHermes", mandant, text, werte }),
    uhr: uhrDesKindes(child),
    anfragen: Object.freeze({
      zaehlen: (muster, wert) => frageKind(child, { art: "anfragenZaehlen", kennung: randomUUID(), muster: muster.source, wert }),
      gezaehlt: (kennung) => frageKind(child, { art: "anfragenGezaehlt", kennung }),
    }),
    stoeren: Object.freeze({
      mitFehler: (muster) => frageKind(child, { art: "anfragenStoeren", muster: muster.source, weise: "fehler" }),
      haengend: (muster) => frageKind(child, { art: "anfragenStoeren", muster: muster.source, weise: "haengen" }),
      gehalten: () => frageKind(child, { art: "anfragenGehalten" }),
      aufheben: () => frageKind(child, { art: "anfragenFreigeben" }),
    }),
    speichern: Object.freeze({
      anhalten: () => frageKind(child, { art: "speichernAnhalten" }),
      freigeben: () => frageKind(child, { art: "speichernFreigeben" }),
    }),
    stop: () => kindBeenden(child, fahrzeug),
    neustart: () => kindNeuStarten({ child, vorbereitet }),
  };
}

async function kindNeuStarten({ child, vorbereitet }) {
  const abbild = path.join(vorbereitet.dataDir, `abbild-${randomUUID()}.tar`);
  try {
    await frageKind(child, { art: "abbild", datei: abbild });
  } catch (fehler) {
    await kindBeenden(child, vorbereitet.fahrzeug);
    throw fehler;
  }
  if (child.exitCode === null && child.signalCode === null) {
    const beendet = once(child, "exit");
    child.kill("SIGTERM");
    await beendet;
  }
  const { optionen } = vorbereitet;
  const naechste = { ...vorbereitet, bestand: {}, optionen: { ...optionen, env: { ...optionen.env, [ABBILD_VARIABLE]: abbild } } };
  const kind = spawn(process.execPath, [KIND_SKRIPT], naechste.optionen);
  const { ausgabe, ereignisse } = ausgabeSammeln(kind);
  laufendeAusgaben.add(ausgabe);
  kind.once("exit", () => laufendeAusgaben.delete(ausgabe));
  try {
    const start = await kindHochfahren(kind, naechste.bestand);
    await startzeileAbwarten(ausgabe, ereignisse);
    return laufendesKind({ child: kind, ...start, vorbereitet: naechste, ausgabe, ereignisse });
  } catch (fehler) {
    await kindBeenden(kind, vorbereitet.fahrzeug);
    throw new Error(`Hermes auf pglite nicht neu gestartet: ${fehler.message}\nAusgabe:\n${ausgabe.text}`, { cause: fehler });
  }
}

export async function starteHermesAufPglite(optionen = {}) {
  const vorbereitet = await kindVorbereiten(optionen);
  const child = spawn(process.execPath, [KIND_SKRIPT], vorbereitet.optionen);
  const { ausgabe, ereignisse } = ausgabeSammeln(child);
  laufendeAusgaben.add(ausgabe);
  child.once("exit", () => laufendeAusgaben.delete(ausgabe));
  try {
    const start = await kindHochfahren(child, vorbereitet.bestand, vorbereitet.vorStart);
    await startzeileAbwarten(ausgabe, ereignisse);
    return laufendesKind({ child, ...start, vorbereitet, ausgabe, ereignisse });
  } catch (fehler) {
    await kindBeenden(child, vorbereitet.fahrzeug);
    throw new Error(`Hermes auf pglite nicht gestartet: ${fehler.message}\nAusgabe:\n${ausgabe.text}`, { cause: fehler });
  }
}

const NUTZUNGSEREIGNIS_SQL = `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at, stripe_meter_sent)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`;

export async function starteHermesAufPgliteMitNutzungsereignissen({ seed, ...optionen }) {
  const { usageEvents = [], ...bestand } = seed;
  const srv = await starteHermesAufPglite({ ...optionen, seed: bestand });
  try {
    for (const e of usageEvents) {
      await srv.sql(NUTZUNGSEREIGNIS_SQL, [e.id, e.tenantId, e.callId, e.kind, e.quantity, e.costCents, e.occurredAt, e.stripeMeterSent]);
    }
  } catch (fehler) {
    await srv.stop();
    throw fehler;
  }
  return srv;
}

export async function starteHermesAufPgliteBisAbbruch(optionen = {}) {
  const vorbereitet = await kindVorbereiten(optionen);
  const child = spawn(process.execPath, [KIND_SKRIPT], vorbereitet.optionen);
  const { ausgabe } = ausgabeSammeln(child);
  const geschlossen = once(child, "close");
  const gestartet = await kindHochfahren(child, vorbereitet.bestand, vorbereitet.vorStart).then(
    () => true,
    () => false,
  );
  await kindBeenden(child, vorbereitet.fahrzeug);
  const [code] = await geschlossen;
  assert.equal(gestartet, false, `Hermes auf pglite gestartet, Abbruch erwartet. Ausgabe:\n${ausgabe.text}`);
  return { code, output: ausgabe.text };
}

export async function oeffneSpeicherAufGesetzterUmgebung() {
  const { config } = await import("../src/config.ts");
  if (!config.store.databaseUrl) throw new Error("Speicher ist nicht pg: keine Datenbankadresse gesetzt");
  const { oeffneSpeicherAn } = await import("./gemeinsam/speicher-oeffnen.js");
  const speicher = await import("../src/store.js");
  return oeffneSpeicherAn(speicher);
}
