import assert from "node:assert/strict";
import { AsyncResource } from "node:async_hooks";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { macheKundendaten } from "../src/kundendaten/eingang.ts";
import * as pgSpeicher from "../src/store/pg.ts";
import { BOOTSTRAP_TENANT_ID } from "../src/begriffe/mandant.ts";
import { macheSchreibstand, macheSpeicherSperre } from "../src/store/pg.ts";
import { besitzLageVon, eigeneKennung, mitSchritten } from "../src/store/eingang.js";
import { macheAnrufAnlegen, macheAnrufdaten } from "../src/anrufdaten/eingang.ts";
import { macheAnrufAnspruch, macheAnrufedaten, macheAnrufende } from "../src/anrufe/eingang.ts";
import { macheNummerndaten } from "../src/nummern/eingang.ts";
import { macheRueckfragedaten } from "../src/consult/eingang.ts";
import { machePosteingangsdaten } from "../src/posteingang/eingang.ts";
import { anrufZaehlen, macheAbrechnungsdaten } from "../src/billing/eingang.ts";
import { macheBetriebsdaten } from "../src/betrieb/eingang.ts";
import { applySchema, schemaDdl } from "../src/db/migrate.ts";
import { migrate } from "../src/db/migrate.ts";
import { offeneArbeitAbwarten } from "../src/utils/eingang.ts";
import { mitAntwortHalt } from "./gemeinsam/antwort-halt.js";
import { warteAuf } from "./gemeinsam/instanz-ausgabe.js";
import { frageKind, hintergrundDesKindes, uhrDesKindes } from "./gemeinsam/kind-fragen.js";
import { saeeFestePreisliste } from "./gemeinsam/preisliste-saat.js";
import { inAusleihe, sitzungsSperre } from "./gemeinsam/sitzungs-sperre.js";
import { ausgabeSammeln, kindBeenden, portAusStartzeile, startAbwarten } from "./gemeinsam/serverstart.js";
import { aufraeumenVormerken, neueTestdatenbank, vorlage } from "./testdatenbank.js";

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
    const beiAenderung = AsyncResource.bind(() => void pruefen());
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
  const { defaultSettings } = await import("../src/store/eingang.js");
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
    await offeneArbeitAbwarten();
    await Promise.allSettled([...offen]);
  } while (offen.size);
}

const haltbar = (db, ohneAusleihe) =>
  mitAntwortHalt((text, werte, onNotice) => db.query(text, werte, { onNotice }), (freigabe) => ohneAusleihe(() => freigabe)).query;

export async function makePgTestStore({ mitHalt = false } = {}) {
  let store = null;
  const anlegen = aufraeumenVormerken(() => store);
  const db = await anlegen(await schemaVorlageHolen());
  const offen = new Set();
  const ausleihen = sitzungsSperre();
  const runner = mitSchritten({
    withClient: (fn) => {
      const lauf = inAusleihe(ausleihen, (ohneAusleihe) => fn({ query: mitHalt ? haltbar(db, ohneAusleihe) : (t, p) => db.query(t, p), exec: (sql) => db.exec(sql), ohneAusleihe }));
      offen.add(lauf);
      const fertig = () => offen.delete(lauf);
      lauf.then(fertig, fertig);
      return lauf;
    },
  });
  offeneArbeitJeLaeufer.set(runner, offen);
  store = makePgStore(runner);
  await store.init();
  datenbankJeSpeicher.set(store, db);
  return { store, db, runner };
}

const NUMMER_VORGABE = Object.freeze({ provider: "telnyx" });
const auftragVorgabe = ({ numberId }) => ({ kind: "provision_number", status: "queued", idempotencyKey: `provision_${numberId}` });

export async function legeNummernAn(speicherOderDb, { numbers = [], provisioningJobs = [] }) {
  const { fuegeBestandszeileEin } = await import("./gemeinsam/testdatenbank-bestand.js");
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

export async function legeTerminAn(speicherOderDb, { tenantId, title, start, end }) {
  const { schreibeKalender } = await import("./gemeinsam/testdatenbank-bestand.js");
  const db = datenbankJeSpeicher.get(speicherOderDb) ?? speicherOderDb;
  const termin = { id: `ev_${title}`, title, start, end };
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
  await schreibeKalender(db, { calendar: { [tenantId]: [termin] } });
  return termin;
}

export async function setzeZusammenfassung(speicherOderDb, { tenantId, callId, summary }) {
  const db = datenbankJeSpeicher.get(speicherOderDb) ?? speicherOderDb;
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
  const { rows } = await db.query("UPDATE call SET summary = $2 WHERE id = $1 RETURNING id", [callId, summary]);
  if (rows.length !== 1) throw new Error(`setzeZusammenfassung: Anruf ${callId} von ${tenantId} steht nicht in der Datenbank`);
}

const OHNE_SPALTE_IN_CALL = new Set(["transcript", "actionItemIds"]);
const mitMillisekunden = (zeitpunkt) => (zeitpunkt ? new Date(zeitpunkt).toISOString() : null);

export async function legeAnrufeAn(db, calls) {
  const { fuegeBestandszeileEin } = await import("./gemeinsam/testdatenbank-bestand.js");
  for (const [index, call] of calls.entries()) {
    const anruf = Object.fromEntries(Object.entries(call).filter(([feld]) => !OHNE_SPALTE_IN_CALL.has(feld)));
    const endedAt = mitMillisekunden(anruf.endedAt);
    const werte = { streamToken: `st_${anruf.id}`, status: "completed", startedAt: endedAt, ...anruf, endedAt };
    await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active') ON CONFLICT (id) DO NOTHING", [anruf.tenantId]);
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [anruf.tenantId]);
    await fuegeBestandszeileEin(db, "calls", { werte, pfad: `calls.${index}` });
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

export async function testdatenbankAlsRolleOhneSuperuser() {
  const db = await neueTestdatenbank();
  await db.exec(
    `CREATE ROLE ${ROLLE_OHNE_SUPERUSER} NOLOGIN NOSUPERUSER NOBYPASSRLS CREATEROLE;
     GRANT CREATE ON SCHEMA public TO ${ROLLE_OHNE_SUPERUSER};
     SET ROLE ${ROLLE_OHNE_SUPERUSER};`,
  );
  return { query: (...argumente) => db.query(...argumente), exec: (...argumente) => db.exec(...argumente) };
}

export const liesUeberAlleKunden = (...angaben) => pgSpeicher.liesUeberAlleKunden(...angaben);

export { BOOTSTRAP_TENANT_ID };

export function makePgStore(runner, { einstellungenFristMs, kennung, ...optionen } = {}) {
  const schreibstand = macheSchreibstand();
  const speicher = pgSpeicher.makePgStore(runner, { ...optionen, ...schreibstand });
  speicher.withStoreLock = macheSpeicherSperre();
  const { nachLaufendenSchreibern } = speicher;
  const leseVerbindung = runner;
  const schreibVerbindung = schreibstand.schreibvorgaenge.laeufer(runner);
  const verbindungen = { lesend: leseVerbindung, schreibend: schreibVerbindung };
  const kundendaten = macheKundendaten({ ...verbindungen, nachLaufendenSchreibern, einstellungenFristMs });
  const anrufdaten = macheAnrufdaten({ ...verbindungen, ...schreibstand, nachLaufendenSchreibern });
  const anrufAnlegen = macheAnrufAnlegen({ runner: leseVerbindung, schreiber: schreibVerbindung, ...schreibstand, anrufZaehlen });
  const anrufAnspruch = macheAnrufAnspruch({ ...schreibstand, anrufBeanspruchen: anrufAnlegen.anrufBeanspruchen });
  const anrufende = macheAnrufende({ runner: leseVerbindung, schreibreihe: schreibstand.schreibreihe, wache: schreibstand.wache });
  const rueckfragedaten = macheRueckfragedaten({ lesend: leseVerbindung });
  const posteingangsdaten = machePosteingangsdaten({
    ...verbindungen,
    posteingangGesehen: anrufdaten.posteingangGesehen,
    zusammenfassungSchreiben: anrufdaten.zusammenfassungSchreiben,
  });
  const kennungLesen = kennung === undefined ? eigeneKennung : async () => kennung;
  const anrufedaten = macheAnrufedaten({
    ...verbindungen,
    besitzLage: async () => besitzLageVon(leseVerbindung, await kennungLesen()),
    schreibeJeAnruf: schreibstand.schreibreihe.schreibeJeAnruf,
  });
  const nummerndaten = macheNummerndaten({
    ...speicher,
    ...anrufdaten,
    ...verbindungen,
    kundendaten,
    eigeneKennung: kennungLesen,
    fristMs: einstellungenFristMs,
  });
  const betriebsdaten = macheBetriebsdaten({ ...verbindungen, eigeneKennung: kennungLesen });
  const abrechnungsdaten = macheAbrechnungsdaten({ runner: leseVerbindung, schreiber: schreibVerbindung });
  return { ...speicher, leseVerbindung, schreibVerbindung, ...kundendaten, ...anrufdaten, ...anrufAnlegen, ...anrufAnspruch, ...anrufende, ...anrufedaten, ...nummerndaten, ...rueckfragedaten, ...posteingangsdaten, ...betriebsdaten, ...abrechnungsdaten };
}

export const makePgStoreMitSperre = makePgStore;

export const schemaErneutAnwenden = (db) =>
  applySchema({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) });

export const schemaMitStartdatenAnlegen = (db) =>
  migrate({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }, BOOTSTRAP_TENANT_ID);

export const migrationenStarten = (db, ordner) =>
  migrate({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }, BOOTSTRAP_TENANT_ID, ordner);

const FASSADE_DATENBANK = "postgres://fassade-testdatenbank.invalid/hermes";

export async function oeffneFassadeAufTestdatenbank() {
  const { pgSpeicherKonfiguration } = await import("./gemeinsam/pg-start-umgebung.js");
  const { config } = await import("../src/config.ts");
  Object.assign(config.store, pgSpeicherKonfiguration(FASSADE_DATENBANK));
  const db = await neueHermesDatenbank();
  const { poolAufTestdatenbank } = await import("./abrechnung/server-mit-testdatenbank.js");
  poolAufTestdatenbank(db);
  const { oeffneSpeicherAn } = await import("./gemeinsam/speicher-oeffnen.js");
  const speicher = await oeffneSpeicherAn(await import("../src/store/eingang.js"));
  return { speicher, db };
}

const ABBILD_VARIABLE = "HERMES_TESTDATENBANK_ABBILD";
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
  await saeeFestePreisliste((text, werte) => db.query(text, werte));
  return db;
}

const KIND_SKRIPT = "test/gemeinsam/hermes-auf-testdatenbank-kind.js";
const KIND_DATENBANK = "postgres://hermes-testdatenbank.invalid/hermes";

async function kindVorbereiten({ env = {}, seed, ownerNumber, vorStart = [] }) {
  const helfer = await import("./helpers.js");
  const { pgStartUmgebung } = await import("./gemeinsam/pg-start-umgebung.js");
  const { kindUmgebung } = await import("./gemeinsam/kind-umgebung.mjs");
  const { STDIN_FUER_ELTERNWAECHTER } = await import("./gemeinsam/elternwaechter.mjs");
  const { vorspannFuerStart } = await import("./gemeinsam/vorspann-fahrzeug.js");
  const fahrzeug = await vorspannFuerStart(env);
  const ohneStartnummer = ownerNumber === null ? { BOOTSTRAP_E164: "", BOOTSTRAP_PROVIDER: "" } : {};
  const dienst = helfer.elFakeFuerStart(pgStartUmgebung(KIND_DATENBANK, { ...ohneStartnummer, ...fahrzeug.env }));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-testdatenbank-"));
  return {
    fahrzeug,
    dataDir,
    bestand: helfer.ensureOwnerNumber(seed ?? helfer.seedState(), ownerNumber),
    vorStart,
    externeAdresse: helfer.externalIp(),
    optionen: {
      cwd: helfer.ROOT,
      env: kindUmgebung({ ...helfer.BASE_ENV, ...dienst, DATA_DIR: dataDir }),
      stdio: [STDIN_FUER_ELTERNWAECHTER, "pipe", "pipe", "ipc"],
    },
  };
}

async function kindHochfahren(child, gesammelt, { bestand, vorStart = [] }) {
  let grund = "";
  const gemeldet = new Promise((fertig) => {
    child.on("message", function beiMeldung(meldung) {
      if (meldung?.art === "wartet") child.send({ bestand, vorStart });
      if (meldung?.art === "fehler") grund = `\nGrund: ${meldung.meldung}`;
      if (meldung?.art !== "bereit") return;
      child.off("message", beiMeldung);
      fertig({ port: meldung.port, startabfragen: meldung.startabfragen });
    });
  });
  const bereit = Promise.all([gemeldet, portAusStartzeile(gesammelt)]).then(([start]) => start);
  try {
    return await startAbwarten(child, gesammelt, { name: "Hermes auf der Testdatenbank", bereit });
  } catch (fehler) {
    throw new Error(`${fehler.message}${grund}`, { cause: fehler });
  }
}

function kindAusgabeSammeln(child) {
  const gesammelt = ausgabeSammeln(child);
  child.on("message", (meldung) => {
    if (meldung?.art === "aenderung") gesammelt.ereignisse.emit("aenderung", meldung.quelle);
  });
  return gesammelt;
}

async function kindStarten(vorbereitet) {
  const child = spawn(process.execPath, [KIND_SKRIPT], vorbereitet.optionen);
  const gesammelt = kindAusgabeSammeln(child);
  try {
    const start = await kindHochfahren(child, gesammelt, vorbereitet);
    return laufendesKind({ child, ...start, vorbereitet, ...gesammelt });
  } catch (fehler) {
    await vorbereitet.fahrzeug.close();
    throw fehler;
  }
}

async function kindUndFahrzeugBeenden(child, fahrzeug) {
  await fahrzeug.close();
  await kindBeenden(child);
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
    preislisteStand: () => frageKind(child, { art: "preislisteStand" }),
    preisJeMinute: ({ von, nach }) => frageKind(child, { art: "preisJeMinute", von, nach }),
    sql: (text, werte) => frageKind(child, { art: "sql", text, werte }),
    sqlAlsHermes: (mandant, text, werte) => frageKind(child, { art: "sqlAlsHermes", mandant, text, werte }),
    uhr: uhrDesKindes(child),
    hintergrund: hintergrundDesKindes(child),
    anfragen: Object.freeze({
      zaehlen: (muster, wert) => frageKind(child, { art: "anfragenZaehlen", kennung: randomUUID(), muster: muster.source, wert }),
      gezaehlt: (kennung) => frageKind(child, { art: "anfragenGezaehlt", kennung }),
    }),
    ueberHermesVerbindung: (anweisungen) => frageKind(child, { art: "ueberHermesVerbindung", anweisungen }),
    halt: Object.freeze({
      anzahl: (name) => frageKind(child, { art: "haltAnzahl", name }),
      freigeben: (name) => frageKind(child, { art: "haltFreigeben", name }),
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
    stop: () => kindUndFahrzeugBeenden(child, fahrzeug),
    neustart: ({ env = {} } = {}) => kindNeuStarten({ child, vorbereitet, env }),
  };
}

async function kindNeuStarten({ child, vorbereitet, env }) {
  const abbild = path.join(vorbereitet.dataDir, `abbild-${randomUUID()}.tar`);
  try {
    await frageKind(child, { art: "abbild", datei: abbild });
  } catch (fehler) {
    await kindUndFahrzeugBeenden(child, vorbereitet.fahrzeug);
    throw fehler;
  }
  await kindBeenden(child);
  const { optionen } = vorbereitet;
  return kindStarten({ ...vorbereitet, bestand: {}, vorStart: [], optionen: { ...optionen, env: { ...optionen.env, ...env, [ABBILD_VARIABLE]: abbild } } });
}

export async function starteHermesAufTestdatenbank(optionen = {}) {
  return kindStarten(await kindVorbereiten(optionen));
}

const NUTZUNGSEREIGNIS_SQL = `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at, stripe_meter_sent)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`;

export async function starteHermesAufTestdatenbankMitNutzungsereignissen({ seed, ...optionen }) {
  const { usageEvents = [], ...bestand } = seed;
  const srv = await starteHermesAufTestdatenbank({ ...optionen, seed: bestand });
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

export async function starteHermesAufTestdatenbankBisAbbruch(optionen = {}) {
  const vorbereitet = await kindVorbereiten(optionen);
  const child = spawn(process.execPath, [KIND_SKRIPT], vorbereitet.optionen);
  const gesammelt = kindAusgabeSammeln(child);
  const { ausgabe } = gesammelt;
  const geschlossen = once(child, "close");
  const gestartet = await kindHochfahren(child, gesammelt, vorbereitet).then(
    () => true,
    () => false,
  );
  await kindUndFahrzeugBeenden(child, vorbereitet.fahrzeug);
  const [code] = await geschlossen;
  assert.equal(gestartet, false, `Hermes auf der Testdatenbank gestartet, Abbruch erwartet. Ausgabe:\n${ausgabe.text}`);
  return { code, output: ausgabe.text };
}

export async function oeffneSpeicherAufGesetzterUmgebung() {
  const { config } = await import("../src/config.ts");
  if (!config.store.databaseUrl) throw new Error("Speicher ist nicht pg: keine Datenbankadresse gesetzt");
  const { oeffneSpeicherAn } = await import("./gemeinsam/speicher-oeffnen.js");
  const speicher = await import("../src/store/eingang.js");
  return oeffneSpeicherAn(speicher);
}
