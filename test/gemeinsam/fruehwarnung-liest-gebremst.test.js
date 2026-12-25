import { EventEmitter } from "node:events";
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

import { BASE_ENV } from "../helpers.js";
import { aufraeumenVormerken, vorlage } from "../pglite-helfer.js";
import { poolAufPglite, serverImportieren } from "../abrechnung/server-mit-testdatenbank.js";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { abrufOhnePool } from "./abruf-ohne-pool.mjs";
import { pgliteAenderungen } from "./pglite-instanz.js";
import { abrufen, bearer, mitStatusroute, SCHLUESSEL, STATUS_PATH } from "./statusroute-hilfe.mjs";

const HTTP_OK = 200;
const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60 * MS_PER_SECOND;
const STAND_MAX_ALTER_MS = 30 * MS_PER_SECOND;
const NAECHSTE_LESUNG_FAELLIG_MS = STAND_MAX_ALTER_MS + MS_PER_SECOND;
const KURZ_NACH_DER_LESUNG_MS = 5 * MS_PER_SECOND;
const LESE_FRIST_MS = 2 * MS_PER_SECOND;
const RECHTZEITIGE_LESEDAUER_MS = LESE_FRIST_MS - 1;
const SPAETER_NACH_DER_LESUNG_MS = 5 * MS_PER_SECOND;
const UHR_LAEUFT_WEITER_MS = 2 * MS_PER_MINUTE;
const HOECHSTDAUER_MS = 20 * MS_PER_MINUTE;
const LAUFZEIT_S = 3600;
const GLEICHZEITIGE_ABRUFE = 6;
const MANDANT = "t_fruehwarnung_gebremst";
const LESEFEHLER = "Lesefehler der Fruehwarnungsprobe";
const AKTIVE_ANRUFE_SQL = "FROM anruf_frist WHERE art = 'beginn'";
const START = new Date("2026-12-08T10:00:00.000Z");
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal,
  started_at, answered_at, max_duration_s, provider)
  VALUES ($1, $2, $3, 'outbound', 'active', '+4930555000402', '+4915112345678', 'Testziel', $4, $4, ${LAUFZEIT_S}, 'telnyx')`;
const ANDERSWO_BEENDEN_SQL = "UPDATE call SET status = 'completed', ended_at = $1 WHERE id = ANY($2)";
const EIGENE_NUMMER = "+4930555000402";
const ZIEL_NUMMER = "+4915112345678";
const ALLE_BEENDEN_SQL = "UPDATE call SET status = 'completed', ended_at = $1 WHERE status = 'active'";
const ZEITGRENZE_MS = 120_000;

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
const laufendeAbfragen = new Set();
const echteAbfrage = (text, werte) => db.query(text, werte);
const echteVerbindung = pg.Pool.prototype.connect;
pg.Pool.prototype.connect = async function verbindungMitLeseschalter() {
  const verbindung = await echteVerbindung.call(this);
  const echteVerbindungsabfrage = verbindung.query;
  const abfrage = (text, werte) => {
    const laufend = echteVerbindungsabfrage(text, werte).finally(() => laufendeAbfragen.delete(laufend));
    laufendeAbfragen.add(laufend);
    return laufend;
  };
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
    protokoll.ereignisse.emit("aenderung", "protokoll");
    original(...teile);
  };
}

const datenbankGeaendert = (quelle) => protokoll.ereignisse.emit("aenderung", quelle);
pgliteAenderungen.on("aenderung", datenbankGeaendert);

globalThis.fetch = ((echtesFetch) => async (url, optionen) => {
  if (new URL(String(url)).hostname === "127.0.0.1") return echtesFetch(url, optionen);
  throw new Error(`Testaufbau: Zugriff nach außen gesperrt (${String(url)})`);
})(globalThis.fetch);

store = await import("../../src/store.js");
const { legeMandantAn, legeNummernAn, warteBis } = await import("../pg-helpers.js");
await store.oeffneSpeicher();
await db.transaction(async (tx) => {
  await legeMandantAn(tx, MANDANT, { kycLevel: "card", ownerName: "Fruehwarnung Gebremst" });
  await tx.query("SELECT set_config('app.current_tenant', '', false)");
});
await db.transaction((tx) => legeNummernAn(tx, { numbers: [{ id: "num_fruehwarnung_gebremst", tenantId: MANDANT, e164: "+4915799990061", provider: "telnyx", status: "active" }] }));
const uhr = { jetztMs: START.getTime() };
mock.timers.enable({ apis: ["Date", "setInterval"], now: START });
const server = await serverImportieren();
mock.timers.reset();
mock.timers.enable({ apis: ["Date"], now: START });
const basis = `http://127.0.0.1:${server.address().port}`;

test.after(() => {
  pgliteAenderungen.off("aenderung", datenbankGeaendert);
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

const mandantSetzen = () => echteAbfrage("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);

async function alsMandant(text, werte) {
  await mandantSetzen();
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
  const antwort = await abrufOhnePool(`${basis}${STATUS_PATH}`, { headers: { authorization: bearer(SCHLUESSEL) } });
  assert.equal(antwort.status, HTTP_OK);
  return (await antwort.json()).anrufeUeberHoechstdauer;
}

async function healthz() {
  const antwort = await abrufOhnePool(`${basis}/healthz`);
  assert.equal(antwort.status, HTTP_OK, "Healthz bleibt grün");
  const koerper = await antwort.json();
  assert.equal(koerper.ok, true);
  return koerper.anrufeUeberHoechstdauer ?? 0;
}

function logzeileErschienen(t, text, ab) {
  return warteBis(t, { quellen: [protokoll.ereignisse] }, () => protokoll.zeilen.slice(ab).some((zeile) => zeile.includes(text)));
}

function lesungenSeit(vorher) {
  return lesung.begonnen - vorher;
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

function eigenerAnruf(id, alterMinuten) {
  return { id, alterMinuten };
}

async function eigeneAnrufeImSpiegel(t, eigene) {
  await mandantSetzen();
  for (const { id, alterMinuten } of eigene) {
    mock.timers.setTime(uhr.jetztMs - alterMinuten * MS_PER_MINUTE);
    store.createCall({ id, tenantId: MANDANT, direction: "outbound", from: EIGENE_NUMMER, to: ZIEL_NUMMER, maxDurationS: LAUFZEIT_S, provider: "telnyx" });
    mock.timers.setTime(uhr.jetztMs);
    await store.persistCall(id);
  }
  t.after(async () => {
    for (const { id } of eigene) await store.endCallRecord(id);
  });
}

async function anderswoBeendet(eigene) {
  await alsMandant(ANDERSWO_BEENDEN_SQL, [jetzt(), eigene.map(({ id }) => id)]);
}

async function abrufWaehrendLesungHaengt(abruf) {
  const zustand = { fertig: false };
  const antwort = abruf().finally(() => {
    zustand.fertig = true;
  });
  while (!zustand.fertig) {
    await new Promise((weiter) => setImmediate(weiter));
    if (laufendeAbfragen.size === 0) vorspulen(LESE_FRIST_MS);
  }
  return antwort;
}

async function rechtzeitigGelesen(nachher) {
  await neuerStand();
  assert.equal(await status(), 0, "gelesener Stand: kein Anruf über der Höchstdauer");
  await anrufNurInDerDatenbank(`call_rechtzeitig_${nachher.name}`, 25);
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  const ab = protokoll.zeilen.length;
  await mitGesteuerterFrist(async () => {
    const gehalten = haengendeLesung();
    const antwort = healthz();
    await Promise.race([gehalten.begonnen, antwort]);
    vorspulen(RECHTZEITIGE_LESEDAUER_MS);
    gehalten.weiter();
    assert.equal(await antwort, 1, "die Lesung nach 1 999 ms ist rechtzeitig, gemeldet wird ihr Ergebnis 1 statt des alten Stands 0");
    await nachher(ab);
  });
}

test("Kriterium 3: ohne je gelungene Lesung meldet die Frühwarnung bei jedem Lesefehler den eigenen Spiegel", async (t) => {
  await eigeneAnrufeImSpiegel(t, [eigenerAnruf("call_db_lange_weg", 25)]);
  scheiterndeLesung();
  assert.equal(await status(), 1, "ohne gelesenen Stand zählt der Spiegel mit einem Anruf über der Höchstdauer");
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  assert.equal(await status(), 1, "auch beim nächsten gescheiterten Versuch zählt der Spiegel");
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  assert.equal(await status(), 1, "solange jede Lesung scheitert, bleibt es beim Spiegel");
  lesung.verhalten = null;
});

test("Kriterium 1 und 2: ein aktiver Anruf von 25 Minuten, der nur in der Datenbank steht, zählt in Status und Healthz", { timeout: ZEITGRENZE_MS }, async (t) => {
  await neuerStand();
  await anrufNurInDerDatenbank("call_nur_db_alt", 25);
  await anrufNurInDerDatenbank("call_nur_db_jung", 19);
  await anrufNurInDerDatenbank("call_nur_db_fertig", 21);
  await alsMandant("UPDATE call SET status = 'completed', ended_at = $1 WHERE id = 'call_nur_db_fertig'", [jetzt()]);
  const ab = protokoll.zeilen.length;
  assert.equal(await status(), 1, "Status zählt nur den aktiven Anruf über 20 Minuten aus der Datenbank");
  assert.equal(await healthz(), 1, "Healthz zählt den aktiven Anruf über 20 Minuten aus der Datenbank");
  await logzeileErschienen(t, "[fruehwarnung] webhooksAbgewiesen=0 anrufeUeberHoechstdauer=1", ab);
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

test("Kriterium 3: scheitert die Lesung, melden Status und Healthz den zuletzt gelesenen Stand und das Log nennt den Fehler", { timeout: ZEITGRENZE_MS }, async (t) => {
  await neuerStand();
  await anrufNurInDerDatenbank("call_stand", 25);
  assert.equal(await status(), 1, "Status zählt den Anruf aus der Datenbank");
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  scheiterndeLesung();
  const ab = protokoll.zeilen.length;
  assert.equal(await healthz(), 1, "nach dem Lesefehler gilt der zuletzt gelesene Stand");
  await logzeileErschienen(t, `[fruehwarnung] Anrufe nicht lesbar (Fehler): ${LESEFEHLER}`, ab);
  assert.equal(await status(), 1, "Status meldet nach dem Lesefehler den zuletzt gelesenen Stand");
  const vorher = lesung.begonnen;
  vorspulen(KURZ_NACH_DER_LESUNG_MS);
  assert.equal(await status(), 1, "5 Sekunden nach dem Fehlversuch gilt weiter der zuletzt gelesene Stand");
  assert.equal(lesungenSeit(vorher), 0, "der gescheiterte Versuch zählt für die 30 Sekunden mit");
});

test("Kriterium 3: scheitert die Lesung und zeigt der eigene Spiegel mehr als der alte Stand, wird der Spiegel gemeldet", async (t) => {
  await neuerStand();
  await anrufNurInDerDatenbank("call_alter_stand", 25);
  assert.equal(await status(), 1, "gelesener Stand: ein Anruf über der Höchstdauer aus der Datenbank");
  await eigeneAnrufeImSpiegel(t, [eigenerAnruf("call_spiegel_eins", 25), eigenerAnruf("call_spiegel_zwei", 25)]);
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  scheiterndeLesung();
  assert.equal(await status(), 2, "Maximum aus altem Stand 1 und Spiegel 2");
  vorspulen(KURZ_NACH_DER_LESUNG_MS);
  assert.equal(await healthz(), 2, "auch zwischen zwei Leseversuchen gilt das Maximum aus Stand und Spiegel");
});

test("Kriterium 1 und 4: ein aktiver Anruf von 19 Minuten zählt erst, wenn die Uhr ohne neue Lesung 2 Minuten weiterläuft; ein beendeter von 21 Minuten nie", async () => {
  await neuerStand();
  await anrufNurInDerDatenbank("call_grenze_jung", 19);
  await anrufNurInDerDatenbank("call_grenze_fertig", 21);
  await alsMandant("UPDATE call SET status = 'completed', ended_at = $1 WHERE id = 'call_grenze_fertig'", [jetzt()]);
  assert.equal(await status(), 0, "19 Minuten aktiv und 21 Minuten beendet zählen nicht");
  assert.equal(await healthz(), 0, "auch Healthz zählt keinen der beiden");
  vorspulen(UHR_LAEUFT_WEITER_MS);
  scheiterndeLesung();
  assert.equal(await status(), 1, "ohne neue Lesung zählt der gelesene Anruf nach 2 Minuten mit der aktuellen Uhr (21 Minuten)");
});

test("Kriterium 3: nach dem Rückfall zählt mit der nächsten gelungenen Lesung wieder nur der gelesene Stand", async (t) => {
  await neuerStand();
  await anrufNurInDerDatenbank("call_ende_rueckfall", 25);
  assert.equal(await status(), 1, "gelesener Stand: ein Anruf über der Höchstdauer aus der Datenbank");
  const spiegel = [eigenerAnruf("call_ende_spiegel_eins", 25), eigenerAnruf("call_ende_spiegel_zwei", 25)];
  await eigeneAnrufeImSpiegel(t, spiegel);
  await anderswoBeendet(spiegel);
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  scheiterndeLesung();
  assert.equal(await status(), 2, "im Rückfall gilt das Maximum aus altem Stand 1 und Spiegel 2");
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  lesung.verhalten = null;
  assert.equal(await healthz(), 1, "nach der nächsten gelungenen Lesung zählt nur der gelesene Stand 1, nicht der Spiegel 2");
  vorspulen(KURZ_NACH_DER_LESUNG_MS);
  assert.equal(await status(), 1, "auch 5 Sekunden später ohne neue Lesung zählt nur der gelesene Stand 1");
});

test("Kriterium 3: eine Lesung, die nach 1 999 ms fertig wird, ist rechtzeitig: ihr Ergebnis wird gemeldet, und keine Zeile (Frist) erscheint", () =>
  rechtzeitigGelesen(async function sofort(ab) {
    assert.deepEqual(fristZeilenSeit(ab), [], "nach einer rechtzeitigen Lesung erscheint keine Zeile (Frist)");
  }));

test("Kriterium 3: nach einer rechtzeitigen Lesung erscheint auch 5 000 ms später keine Zeile (Frist)", () =>
  rechtzeitigGelesen(async function spaeter(ab) {
    vorspulen(SPAETER_NACH_DER_LESUNG_MS);
    assert.deepEqual(fristZeilenSeit(ab), [], "der Zeitgeber der Frist ist nach der rechtzeitigen Lesung geräumt");
  }));

test("Kriterium 3: ist die Lesung nach genau 2 000 ms nicht fertig, antwortet Healthz grün mit dem alten Stand und genau einer Zeile (Frist); die danach gelungene Lesung zählt", { timeout: ZEITGRENZE_MS }, async (t) => {
  await neuerStand();
  assert.equal(await status(), 0, "gelesener Stand: kein Anruf über der Höchstdauer");
  await anrufNurInDerDatenbank("call_frist_gerissen", 25);
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  const ab = protokoll.zeilen.length;
  await mitGesteuerterFrist(async () => {
    const gehalten = haengendeLesung();
    const antwort = healthz();
    await Promise.race([gehalten.begonnen, antwort]);
    vorspulen(LESE_FRIST_MS);
    assert.equal(await antwort, 0, "nach 2 000 ms antwortet Healthz mit 200, ok und dem alten Stand 0");
    await logzeileErschienen(t, "[fruehwarnung] Anrufe nicht lesbar (Frist)", ab);
    assert.equal(fristZeilenSeit(ab).length, 1, "genau eine Zeile (Frist)");
    gehalten.weiter();
  });
  assert.equal(await healthz(), 1, "die nach der Frist gelungene Lesung zählt beim nächsten Abruf");
  assert.equal(fristZeilenSeit(ab).length, 1, "keine weitere Zeile (Frist)");
});

test("Kriterium 3 und 4: solange eine Lesung nach gerissener Frist hängt, beginnt keine zweite, und gemeldet wird der alte Stand", { timeout: ZEITGRENZE_MS }, async (t) => {
  await neuerStand();
  await anrufNurInDerDatenbank("call_vor_der_frist", 25);
  assert.equal(await status(), 1, "Status zählt den Anruf aus der Datenbank");
  vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
  const vorher = lesung.begonnen;
  const ab = protokoll.zeilen.length;
  await mitGesteuerterFrist(async () => {
    const gehalten = haengendeLesung();
    const antwort = healthz();
    await Promise.race([gehalten.begonnen, antwort]);
    vorspulen(LESE_FRIST_MS);
    assert.equal(await antwort, 1, "Healthz antwortet nach der Frist mit dem zuletzt gelesenen Stand");
    await logzeileErschienen(t, "[fruehwarnung] Anrufe nicht lesbar (Frist)", ab);
    assert.equal(await abrufWaehrendLesungHaengt(status), 1, "innerhalb von 30 Sekunden gilt der alte Stand");
    vorspulen(NAECHSTE_LESUNG_FAELLIG_MS);
    assert.deepEqual(
      await Promise.all([abrufWaehrendLesungHaengt(status), abrufWaehrendLesungHaengt(healthz)]),
      [1, 1],
      "auch nach 30 Sekunden gilt der alte Stand, solange die Lesung hängt",
    );
    assert.equal(lesung.begonnen - vorher, 1, "die hängende Lesung wird von keiner zweiten überholt");
    gehalten.scheitern(new Error(LESEFEHLER));
    await logzeileErschienen(t, `[fruehwarnung] Anrufe nicht lesbar (Fehler): ${LESEFEHLER}`, ab);
  });
  scheiterndeLesung();
  assert.equal(await status(), 1, "scheitert die Lesung nach der Frist, gilt weiter der alte Stand");
  vorspulen(KURZ_NACH_DER_LESUNG_MS);
  assert.equal(await healthz(), 1, "auch beim nächsten Abruf bis zur nächsten gelungenen Lesung");
});

test("Kriterium 6: ohne übergebene Frühwarnung zählt die Statusroute den eigenen Spiegel und liest die Datenbank nicht", async (t) => {
  const { makeInternStatusRoutes } = await import("../../src/routes/intern-status.js");
  await eigeneAnrufeImSpiegel(t, [eigenerAnruf("call_ohne_fabrik", 25)]);
  const vorher = lesung.begonnen;
  const { ergebnis } = await mitStatusroute({ speicher: store, makeInternStatusRoutes }, {}, (adresse) => abrufen(adresse));
  const koerper = JSON.parse(ergebnis.text);
  assert.equal(koerper.webhooksAbgewiesen, 0);
  assert.equal(koerper.anrufeUeberHoechstdauer, 1, "der Standard zählt den Anruf von 25 Minuten im Spiegel");
  assert.equal(lesung.begonnen, vorher, "ohne übergebene Frühwarnung keine Datenbanklesung");
});
