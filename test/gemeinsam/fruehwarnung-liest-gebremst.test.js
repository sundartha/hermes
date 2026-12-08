import { EventEmitter, once } from "node:events";
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

import { BASE_ENV } from "../helpers.js";
import { aufraeumenVormerken, vorlage } from "../pglite-helfer.js";
import { poolAufPglite, serverImportieren } from "../abrechnung/server-mit-testdatenbank.js";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { abrufMitFrist, fristSignal } from "./antwortfrist.mjs";
import { bearer, SCHLUESSEL, STATUS_PATH } from "./statusroute-hilfe.mjs";

const HTTP_OK = 200;
const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60 * MS_PER_SECOND;
const STAND_MAX_ALTER_MS = 30 * MS_PER_SECOND;
const NAECHSTE_LESUNG_FAELLIG_MS = STAND_MAX_ALTER_MS + MS_PER_SECOND;
const KURZ_NACH_DER_LESUNG_MS = 5 * MS_PER_SECOND;
const LESE_FRIST_MS = 2 * MS_PER_SECOND;
const RECHTZEITIGE_LESEDAUER_MS = 1900;
const HOECHSTDAUER_MS = 20 * MS_PER_MINUTE;
const LAUFZEIT_S = 3600;
const GLEICHZEITIGE_ABRUFE = 6;
const MANDANT = "t_fruehwarnung_gebremst";
const LESEFEHLER = "Lesefehler der Fruehwarnungsprobe";
const AKTIVE_ANRUFE_SQL = "FROM call WHERE tenant_id = $1 AND status = 'active'";
const START = new Date("2026-12-08T10:00:00.000Z");
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal,
  started_at, answered_at, max_duration_s, provider)
  VALUES ($1, $2, $3, 'outbound', 'active', '+4930555000402', '+4915112345678', 'Testziel', $4, $4, ${LAUFZEIT_S}, 'telnyx')`;
const ALLE_BEENDEN_SQL = "UPDATE call SET status = 'completed', ended_at = $1 WHERE status = 'active'";

Object.assign(process.env, BASE_ENV, {
  ...pgSpeicherUmgebung("postgres://fruehwarnung-gebremst.invalid/hermes"),
  SESSION_SECRET: "fruehwarnung-gebremst-signierwert",
  HERMES_STATUS_TOKEN: SCHLUESSEL,
});
let store = null;
const db = await aufraeumenVormerken(() => store)(await vorlage("leer", async () => {}, []));
await db.exec(`CREATE ROLE fruehwarnung_gebremst_app NOSUPERUSER NOBYPASSRLS;
  GRANT CREATE, USAGE ON SCHEMA public TO fruehwarnung_gebremst_app;
  SET ROLE fruehwarnung_gebremst_app;`);
poolAufPglite(db, { exklusiv: false });

const lesung = { begonnen: 0, verhalten: null };
const echteAbfrage = (text, werte) => db.query(text, werte);
const echteVerbindung = pg.Pool.prototype.connect;
pg.Pool.prototype.connect = async function verbindungMitLeseschalter() {
  const verbindung = await echteVerbindung.call(this);
  const abfrage = verbindung.query;
  verbindung.query = (text, werte) => {
    if (!String(text).includes(AKTIVE_ANRUFE_SQL)) return abfrage(text, werte);
    lesung.begonnen += 1;
    return lesung.verhalten ? lesung.verhalten().then(() => abfrage(text, werte)) : abfrage(text, werte);
  };
  return verbindung;
};

const protokoll = { zeilen: [], ereignisse: new EventEmitter() };
for (const stufe of ["log", "warn", "error"]) {
  const original = console[stufe].bind(console);
  console[stufe] = (...teile) => {
    protokoll.zeilen.push(teile.map(String).join(" "));
    protokoll.ereignisse.emit("zeile");
    original(...teile);
  };
}

globalThis.fetch = ((echtesFetch) => async (url, optionen) => {
  if (new URL(String(url)).hostname === "127.0.0.1") return echtesFetch(url, optionen);
  throw new Error(`Testaufbau: Zugriff nach außen gesperrt (${String(url)})`);
})(globalThis.fetch);

store = await import("../../src/store.js");
await store.oeffneSpeicher();
store.load().tenants.push({ id: MANDANT, status: "active", kycLevel: "card", ownerName: "Fruehwarnung Gebremst" });
store.load().numbers.push({ id: "num_fruehwarnung_gebremst", tenantId: MANDANT, e164: "+4915799990061", provider: "telnyx", status: "active" });
store.save();
await store.drainFlushes();
const uhr = { jetztMs: START.getTime() };
mock.timers.enable({ apis: ["Date"], now: START });
const server = await serverImportieren();
const basis = `http://127.0.0.1:${server.address().port}`;
const { rows: mandanten } = await echteAbfrage("SELECT count(*)::int AS zahl FROM tenant");
const LESEABFRAGEN_JE_LESUNG = mandanten[0].zahl;

test.after(() => {
  mock.timers.reset();
  server.closeAllConnections();
  server.close();
});

function vorspulen(ms) {
  uhr.jetztMs += ms;
  mock.timers.tick(ms);
}

function jetzt() {
  return new Date(uhr.jetztMs).toISOString();
}

function vorMinuten(minuten) {
  return new Date(uhr.jetztMs - minuten * MS_PER_MINUTE).toISOString();
}

async function alsMandant(text, werte) {
  await echteAbfrage("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
  return echteAbfrage(text, werte);
}

async function anrufNurInDerDatenbank(id, alterMinuten) {
  await alsMandant(ANRUF_SQL, [id, MANDANT, `tok_${id}`, vorMinuten(alterMinuten)]);
}

async function neuerStand() {
  lesung.verhalten = null;
  await alsMandant(ALLE_BEENDEN_SQL, [jetzt()]);
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
}

async function status() {
  const antwort = await abrufMitFrist(`${basis}${STATUS_PATH}`, { headers: { authorization: bearer(SCHLUESSEL) } });
  assert.equal(antwort.status, HTTP_OK);
  return (await antwort.json()).anrufeUeberHoechstdauer;
}

async function healthz() {
  const antwort = await abrufMitFrist(`${basis}/healthz`);
  assert.equal(antwort.status, HTTP_OK, "Healthz bleibt grün");
  const koerper = await antwort.json();
  assert.equal(koerper.ok, true);
  return koerper.anrufeUeberHoechstdauer ?? 0;
}

async function logBis(text, ab) {
  const signal = fristSignal();
  const gefunden = () => protokoll.zeilen.slice(ab).some((zeile) => zeile.includes(text));
  while (!gefunden()) {
    assert.equal(signal.aborted, false, `Logzeile nicht erschienen: ${text}`);
    await once(protokoll.ereignisse, "zeile", { signal }).catch(() => {});
  }
}

function lesungenSeit(vorher) {
  return (lesung.begonnen - vorher) / LESEABFRAGEN_JE_LESUNG;
}

function haengendeLesung() {
  const schalter = {};
  const gehalten = new Promise((weiter, scheitern) => Object.assign(schalter, { weiter, scheitern }));
  schalter.begonnen = new Promise((gestartet) => {
    lesung.verhalten = () => {
      gestartet();
      return gehalten;
    };
  });
  return schalter;
}

async function mitGesteuerterFrist(arbeit) {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: uhr.jetztMs });
  try {
    await arbeit();
  } finally {
    mock.timers.reset();
    mock.timers.enable({ apis: ["Date"], now: uhr.jetztMs });
  }
}

function fristZeilenSeit(ab) {
  return protokoll.zeilen.slice(ab).filter((zeile) => zeile.includes("[fruehwarnung] Anrufe nicht lesbar (Frist)"));
}

function scheiterndeLesung() {
  lesung.verhalten = () => Promise.reject(new Error(LESEFEHLER));
}

test("Kriterium 1 und 2: ein aktiver Anruf von 25 Minuten, der nur in der Datenbank steht, zählt in Status und Healthz", async () => {
  await neuerStand();
  await anrufNurInDerDatenbank("call_nur_db_alt", 25);
  await anrufNurInDerDatenbank("call_nur_db_jung", 19);
  await anrufNurInDerDatenbank("call_nur_db_fertig", 21);
  await alsMandant("UPDATE call SET status = 'completed', ended_at = $1 WHERE id = 'call_nur_db_fertig'", [jetzt()]);
  const ab = protokoll.zeilen.length;
  assert.equal(await status(), 1, "Status zählt nur den aktiven Anruf über 20 Minuten aus der Datenbank");
  assert.equal(await healthz(), 1, "Healthz zählt den aktiven Anruf über 20 Minuten aus der Datenbank");
  await logBis("[fruehwarnung] webhooksAbgewiesen=0 anrufeUeberHoechstdauer=1", ab);
});

test("Kriterium 4: innerhalb von 30 Sekunden wird nicht erneut gelesen, ein danach eingetragener Anruf erscheint nach 30 Sekunden", async () => {
  await neuerStand();
  await anrufNurInDerDatenbank("call_bremse_eins", 25);
  const vorher = lesung.begonnen;
  assert.equal(await status(), 1, "Status zählt den Anruf aus der Datenbank");
  await anrufNurInDerDatenbank("call_bremse_zwei", 25);
  vorspulen(STAND_MAX_ALTER_MS - MS_PER_SECOND);
  assert.equal(await status(), 1, "29 Sekunden nach der Lesung gilt noch der gelesene Stand");
  assert.equal(await healthz(), 1, "Healthz teilt den gelesenen Stand");
  assert.equal(lesungenSeit(vorher), 1, "innerhalb von 30 Sekunden genau eine Lesung für Status und Healthz zusammen");
  vorspulen(MS_PER_SECOND);
  assert.equal(await healthz(), 2, "30 Sekunden nach der Lesung wird neu gelesen");
  assert.equal(lesungenSeit(vorher), 2);
});

test("Kriterium 4: gleichzeitige Abrufe von Status und Healthz teilen sich eine Lesung", async () => {
  await neuerStand();
  await anrufNurInDerDatenbank("call_geteilt", 25);
  const vorher = lesung.begonnen;
  const abrufe = Array.from({ length: GLEICHZEITIGE_ABRUFE }, (_, nummer) => (nummer % 2 === 0 ? status() : healthz()));
  assert.deepEqual(await Promise.all(abrufe), Array(GLEICHZEITIGE_ABRUFE).fill(1), "jeder gleichzeitige Abruf zählt den Anruf aus der Datenbank");
  assert.equal(lesungenSeit(vorher), 1, "alle gleichzeitigen Abrufe teilen sich eine Lesung");
});

test("Kriterium 4: die Dauer wird bei jedem Abruf mit der aktuellen Uhr gerechnet, auch ohne neue Lesung", async () => {
  await neuerStand();
  const zehnSekundenVorDerHoechstdauer = (HOECHSTDAUER_MS - 10 * MS_PER_SECOND) / MS_PER_MINUTE;
  await anrufNurInDerDatenbank("call_wird_alt", zehnSekundenVorDerHoechstdauer);
  const vorher = lesung.begonnen;
  assert.equal(await status(), 0, "10 Sekunden vor der Höchstdauer zählt der Anruf noch nicht");
  vorspulen(15 * MS_PER_SECOND);
  assert.equal(await status(), 1, "5 Sekunden über der Höchstdauer zählt der Anruf ohne neue Lesung");
  assert.equal(lesungenSeit(vorher), 1);
});

test("Kriterium 3: scheitert die Lesung, melden Status und Healthz den zuletzt gelesenen Stand und das Log nennt den Fehler", async () => {
  await neuerStand();
  await anrufNurInDerDatenbank("call_stand", 25);
  assert.equal(await status(), 1, "Status zählt den Anruf aus der Datenbank");
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  scheiterndeLesung();
  const ab = protokoll.zeilen.length;
  assert.equal(await healthz(), 1, "nach dem Lesefehler gilt der zuletzt gelesene Stand");
  await logBis(`[fruehwarnung] Anrufe nicht lesbar (Fehler): ${LESEFEHLER}`, ab);
  assert.equal(await status(), 1, "Status meldet nach dem Lesefehler den zuletzt gelesenen Stand");
  const vorher = lesung.begonnen;
  vorspulen(KURZ_NACH_DER_LESUNG_MS);
  assert.equal(await status(), 1, "5 Sekunden nach dem Fehlversuch gilt weiter der zuletzt gelesene Stand");
  assert.equal(lesungenSeit(vorher), 0, "der gescheiterte Versuch zählt für die 30 Sekunden mit");
});

function eigenerAnruf(id, alterMinuten) {
  const beginn = vorMinuten(alterMinuten);
  return { id, tenantId: MANDANT, status: "active", direction: "outbound", maxDurationS: LAUFZEIT_S, startedAt: beginn, answeredAt: beginn };
}

function eigeneAnrufeImSpiegel(t, eigene) {
  const spiegel = store.load().calls;
  spiegel.push(...eigene);
  t.after(() => {
    for (const anruf of eigene) spiegel.splice(spiegel.indexOf(anruf), 1);
  });
}

test("Kriterium 3: scheitert die Lesung und zeigt der eigene Spiegel mehr als der alte Stand, wird der Spiegel gemeldet", async (t) => {
  await neuerStand();
  await anrufNurInDerDatenbank("call_alter_stand", 25);
  assert.equal(await status(), 1, "gelesener Stand: ein Anruf über der Höchstdauer aus der Datenbank");
  eigeneAnrufeImSpiegel(t, [eigenerAnruf("call_spiegel_eins", 25), eigenerAnruf("call_spiegel_zwei", 25)]);
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  scheiterndeLesung();
  assert.equal(await status(), 2, "Maximum aus altem Stand 1 und Spiegel 2");
  vorspulen(KURZ_NACH_DER_LESUNG_MS);
  assert.equal(await healthz(), 2, "auch zwischen zwei Leseversuchen gilt das Maximum aus Stand und Spiegel");
});

test("Kriterium 3: nach dem Rückfall zählt mit der nächsten gelungenen Lesung wieder nur der gelesene Stand", async (t) => {
  await neuerStand();
  await anrufNurInDerDatenbank("call_ende_rueckfall", 25);
  assert.equal(await status(), 1, "gelesener Stand: ein Anruf über der Höchstdauer aus der Datenbank");
  eigeneAnrufeImSpiegel(t, [eigenerAnruf("call_ende_spiegel_eins", 25), eigenerAnruf("call_ende_spiegel_zwei", 25)]);
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  scheiterndeLesung();
  assert.equal(await status(), 2, "im Rückfall gilt das Maximum aus altem Stand 1 und Spiegel 2");
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  lesung.verhalten = null;
  assert.equal(await healthz(), 1, "nach der nächsten gelungenen Lesung zählt nur der gelesene Stand 1, nicht der Spiegel 2");
  vorspulen(KURZ_NACH_DER_LESUNG_MS);
  assert.equal(await status(), 1, "auch ohne neue Lesung zählt nach der gelungenen Lesung nur der gelesene Stand 1");
});

test("Kriterium 3: eine Lesung, die nach 1,9 Sekunden fertig wird, ist rechtzeitig: ihr Ergebnis wird gemeldet, und keine Zeile (Frist) erscheint, auch später nicht", async () => {
  await neuerStand();
  assert.equal(await status(), 0, "gelesener Stand: kein Anruf über der Höchstdauer");
  await anrufNurInDerDatenbank("call_rechtzeitig_gelesen", 25);
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  const ab = protokoll.zeilen.length;
  await mitGesteuerterFrist(async () => {
    const gehalten = haengendeLesung();
    const antwort = healthz();
    await Promise.race([gehalten.begonnen, antwort]);
    vorspulen(RECHTZEITIGE_LESEDAUER_MS);
    gehalten.weiter();
    assert.equal(await antwort, 1, "die Lesung nach 1,9 Sekunden ist rechtzeitig, gemeldet wird ihr Ergebnis 1 statt des alten Stands 0");
    vorspulen(LESE_FRIST_MS);
    assert.deepEqual(fristZeilenSeit(ab), [], "nach einer rechtzeitigen Lesung erscheint keine Zeile (Frist), weder sofort noch später");
  });
});

test("Kriterium 3 und 4: reißt die Lesung die Frist, antwortet Healthz mit dem alten Stand, und keine zweite Lesung überholt sie", async () => {
  await neuerStand();
  await anrufNurInDerDatenbank("call_vor_der_frist", 25);
  assert.equal(await status(), 1, "Status zählt den Anruf aus der Datenbank");
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  const gehalten = haengendeLesung();
  const vorher = lesung.begonnen;
  const ab = protokoll.zeilen.length;
  assert.equal(await healthz(), 1, "Healthz antwortet nach der Frist mit dem zuletzt gelesenen Stand");
  await logBis("[fruehwarnung] Anrufe nicht lesbar (Frist)", ab);
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  assert.deepEqual(await Promise.all([status(), healthz()]), [1, 1], "während die Lesung hängt, gilt der alte Stand");
  assert.equal(lesung.begonnen - vorher, 1, "die hängende Lesung wird von keiner zweiten überholt");
  gehalten.scheitern(new Error(LESEFEHLER));
  await logBis(`[fruehwarnung] Anrufe nicht lesbar (Fehler): ${LESEFEHLER}`, ab);
  scheiterndeLesung();
  assert.equal(await status(), 1, "scheitert die Lesung nach der Frist, gilt weiter der alte Stand");
  vorspulen(KURZ_NACH_DER_LESUNG_MS);
  assert.equal(await healthz(), 1, "auch beim nächsten Abruf bis zur nächsten gelungenen Lesung");
});
