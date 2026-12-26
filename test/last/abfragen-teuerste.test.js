import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";

import { adresseFuer, mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { eineZeile, tabelle } from "../helpers/abfragen-tabelle.js";
import { artJobs, ladeLasttest, spieltEin, VON_HAND } from "../helpers/lasttest-reihe.js";
import { GRUEN, laeuft, ROT, runnerUmgebung } from "../helpers/workflow-ausdruck.js";
import { datenbankAdresse, neuePgliteMitAbfragestatistik } from "../pglite-helfer.js";
import { STAGING_ARTEN } from "../../scripts/last/arten.mjs";
import { zaehleBestand } from "../../scripts/last/bestand-datenbank.mjs";
import { K6_GESTARTET, starteLauf } from "./staging-welt.js";

const SKRIPT = "scripts/last/abfragen.mjs";
const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const modul = await import("../../scripts/last/abfragen.mjs").catch(() => ({}));

const KENNWORT = "abfragen-kennwort-nur-im-test";
const HOST = "datenbank-abfragen.example.invalid";
const DATENBANK_ADRESSE = `postgres://hermes:${KENNWORT}@${HOST}:5432/hermes`;
const UNERREICHBAR = `postgres://hermes:${KENNWORT}@127.0.0.1:1/hermes`;
const EMAIL = "kunde@x.de";
const NUMMER = "4917012345678";
const TOKEN = "geheimtoken";
const HOECHSTENS_ZEILEN = 20;
const HOECHSTENS_ZEICHEN = 200;
const LEBENSZEICHEN_MS = 10_000;
const LESERECHT_FRIST_MS = 20_000;
const RUNDUNG_MS = 0.51;
const ZEITGRENZE_MS = 120_000;
const VERBORGEN = "<insufficient privilege>";
const IN_DIESER_DATENBANK = "dbid = (SELECT oid FROM pg_database WHERE datname = current_database())";

function funktion(name) {
  assert.equal(typeof modul[name], "function", `${SKRIPT} exportiert ${name}`);
  return modul[name];
}

function ablage(t) {
  const ordner = mkdtempSync(path.join(tmpdir(), "hermes-abfragen-"));
  t.after(() => rmSync(ordner, { recursive: true, force: true }));
  const umgebung = { STAGING_DATENBANK_URL: DATENBANK_ADRESSE, GITHUB_STEP_SUMMARY: path.join(ordner, "zusammenfassung.md"), GITHUB_OUTPUT: path.join(ordner, "ausgabe.txt") };
  const lies = (datei) => (existsSync(datei) ? readFileSync(datei, "utf8") : "");
  return {
    umgebung,
    zusammenfassung: () => lies(umgebung.GITHUB_STEP_SUMMARY),
    grund: () => /^grund=(.*)$/m.exec(lies(umgebung.GITHUB_OUTPUT))?.[1],
    dateien: () => lies(umgebung.GITHUB_STEP_SUMMARY) + lies(umgebung.GITHUB_OUTPUT),
  };
}

async function laufe(t, modus, { oeffneDatenbank, warte = async () => undefined }) {
  const fuehreAbfragenAus = funktion("fuehreAbfragenAus");
  const ziel = ablage(t);
  const gesagt = [];
  const optionen = { umgebung: ziel.umgebung, ausgabe: (...teile) => gesagt.push(teile.join(" ")), warte };
  if (oeffneDatenbank) optionen.oeffneDatenbank = oeffneDatenbank;
  const lauf = await fuehreAbfragenAus(modus, optionen).then(
    (code) => ({ code, meldung: "" }),
    (fehler) => ({ code: 1, meldung: String(fehler?.message) }),
  );
  return { ...lauf, grund: ziel.grund(), zusammenfassung: ziel.zusammenfassung(), alles: [lauf.meldung, ...gesagt, ziel.dateien()].join("\n") };
}

function oeffnerFuer(adresse, { rolle, stoere, liefere = (antwort) => antwort, mitBestand = false } = {}) {
  return async () => {
    const verbindung = new pg.Client({ connectionString: adresse });
    verbindung.on("error", () => undefined);
    await verbindung.connect();
    if (rolle) await verbindung.query(`SET ROLE ${rolle}`);
    return {
      abfrage: async (text, werte) => {
        stoere?.(text);
        return liefere(await verbindung.query(text, werte));
      },
      ...(mitBestand && { zaehleBestand: () => zaehleBestand(verbindung) }),
      schliessen: () => verbindung.end().catch(() => undefined),
    };
  };
}

const verschiedene = (nummer, name) => `SELECT ${"1, ".repeat(nummer)}2 AS ${name}`;

async function mitStatistik(t) {
  const db = await neuePgliteMitAbfragestatistik();
  const { adresse, schliessen } = await datenbankAdresse(db);
  t.after(schliessen);
  return { db, adresse };
}

async function zurueckgesetzt(t, adresse) {
  const lauf = await laufe(t, "zuruecksetzen", { oeffneDatenbank: oeffnerFuer(adresse) });
  assert.equal(lauf.code, 0, `das Zurücksetzen gelingt mit allen Rechten, Meldung: ${lauf.meldung}`);
}

async function gemeldet(t, adresse, optionen) {
  const lauf = await laufe(t, "melden", { oeffneDatenbank: oeffnerFuer(adresse, optionen) });
  assert.equal(lauf.code, 0, `das Melden endet grün, Meldung: ${lauf.meldung}`);
  return { ...lauf, zeilen: tabelle(lauf.zusammenfassung) };
}

const ungefaehr = (ist, soll, name) => assert.ok(Math.abs(ist - soll) < RUNDUNG_MS, `${name}: ${ist} ms in der Tabelle, ${soll} ms in der Datenbank`);

test("Die Zusammenfassung nennt nur Abfragen seit dem Zurücksetzen, mit Aufrufen und Zeiten der Datenbank", async (t) => {
  const { db, adresse } = await mitStatistik(t);
  await db.exec("CREATE EXTENSION pg_stat_statements");
  await db.query("SELECT 1 AS vor_dem_lauf");
  await zurueckgesetzt(t, adresse);
  for (const sekunden of [0.01, 0.02, 0.04]) await db.query(`SELECT pg_sleep(${sekunden}) AS im_lauf`);

  const { zeilen } = await gemeldet(t, adresse);

  const { rows } = await db.query(`SELECT calls::int, total_exec_time, mean_exec_time, max_exec_time FROM pg_stat_statements WHERE ${IN_DIESER_DATENBANK} AND query LIKE '%im_lauf%' AND query LIKE '%pg_sleep%'`);
  const zeile = eineZeile(zeilen, "im_lauf");
  assert.equal(zeile.aufrufe, 3);
  assert.equal(rows[0].calls, 3);
  ungefaehr(zeile.gesamt, rows[0].total_exec_time, "Gesamtzeit");
  ungefaehr(zeile.mittel, rows[0].mean_exec_time, "mittlere Zeit");
  ungefaehr(zeile.hoechste, rows[0].max_exec_time, "höchste Zeit");
  const texte = zeilen.map(({ text }) => text).join("\n");
  assert.doesNotMatch(texte, /vor_dem_lauf/, "Abfragen von vor dem Lauf zählen nicht");
  assert.doesNotMatch(texte, /pg_stat_statements/, "die Messung zählt sich nicht selbst mit");
});

test("Zurücksetzen und Melden laufen über die Verbindung aus STAGING_DATENBANK_URL mit verifiziertem TLS", async (t) => {
  const { db, adresse } = await mitStatistik(t);
  const verbinde = pg.Client.prototype.connect;
  const geoeffnet = [];
  t.mock.method(pg.Client.prototype, "connect", function (...argumente) {
    if (this.host !== HOST) return verbinde.apply(this, argumente);
    geoeffnet.push({ host: this.host, tls: this.ssl?.rejectUnauthorized });
    const { host, port, user, database, connectionParameters } = new pg.Client({ connectionString: adresse });
    Object.assign(this, { host, port, user, database, connectionParameters, ssl: false });
    this.connection.ssl = false;
    return verbinde.apply(this, argumente);
  });

  const vorher = await laufe(t, "zuruecksetzen", {});
  assert.equal(vorher.code, 0, `das Zurücksetzen gelingt, Meldung: ${vorher.meldung}`);
  await db.query("SELECT 1 AS im_lauf");
  const nachher = await laufe(t, "melden", {});

  assert.equal(eineZeile(tabelle(nachher.zusammenfassung), "im_lauf").aufrufe, 1);
  assert.ok(geoeffnet.length >= 2, "beide Schritte öffnen eine Verbindung");
  for (const verbindung of geoeffnet) assert.deepEqual(verbindung, { host: HOST, tls: true });
});

test("Von mehr als 20 Abfragen stehen genau die 20 mit der größten Gesamtzeit da, die teuerste zuerst", async (t) => {
  const { db, adresse } = await mitStatistik(t);
  await zurueckgesetzt(t, adresse);
  for (let nummer = 0; nummer < HOECHSTENS_ZEILEN + 5; nummer += 1) await db.query(verschiedene(nummer, `schnell_${nummer}`));
  await db.query("SELECT pg_sleep(0.12) AS einmal_lang");
  for (let mal = 0; mal < 5; mal += 1) await db.query("SELECT pg_sleep(0.06) AS oft_mittel, 1 AS zweite_spalte");

  const { zeilen } = await gemeldet(t, adresse);

  assert.equal(zeilen.length, HOECHSTENS_ZEILEN);
  assert.match(zeilen[0].text, /oft_mittel/, "die Gesamtzeit entscheidet, nicht die Zeit je Aufruf");
  assert.match(zeilen[1].text, /einmal_lang/);
  const zeiten = zeilen.map(({ gesamt }) => gesamt);
  assert.deepEqual(zeiten, [...zeiten].sort((a, b) => b - a));
});

test("Sonderzeichen, Zeilenumbrüche und lange Abfragen zerstören die Tabelle nicht", async (t) => {
  const { db, adresse } = await mitStatistik(t);
  await db.exec("CREATE OPERATOR ` (LEFTARG = int, RIGHTARG = int, FUNCTION = int4pl)");
  await zurueckgesetzt(t, adresse);
  await db.query("SELECT 'a' || 'b' AS sonderzeichen,\n  1 ` 2 AS summe,\r\n  2 * 3 < 4 AS kleiner");
  await db.query(`SELECT 1 AS lange_abfrage, ${Array.from({ length: 80 }, (_, nummer) => `2 AS spalte_${nummer}`).join(", ")}`);

  const { zeilen } = await gemeldet(t, adresse);

  const { text } = eineZeile(zeilen, "sonderzeichen");
  assert.match(text, /\|\|/);
  assert.match(text, /\* .* < .* kleiner/, "Stern und Kleiner-Zeichen bleiben lesbar, der Text geht nach dem Zeilenumbruch weiter");
  const lang = eineZeile(zeilen, "lange_abfrage").text;
  assert.ok(lang.length <= HOECHSTENS_ZEICHEN + 1, `der Text ist auf ${HOECHSTENS_ZEICHEN} Zeichen gekürzt, hat aber ${lang.length}`);
});

test("Abfragen, deren Text die Rolle nicht lesen darf, erscheinen als eine sichtbare Zeile", async (t) => {
  const { db, adresse } = await mitStatistik(t);
  await db.exec("CREATE ROLE ohne_leserecht");
  await zurueckgesetzt(t, adresse);
  for (const [nummer, name] of ["eins", "zwei", "drei"].entries()) await db.query(verschiedene(nummer, name));

  const { zeilen } = await gemeldet(t, adresse, { rolle: "ohne_leserecht" });

  const verborgene = zeilen.filter(({ text }) => text === VERBORGEN);
  assert.equal(verborgene.length, 1, `Tabelle: ${JSON.stringify(zeilen)}`);
  assert.ok(verborgene[0].aufrufe >= 3, "die Aufrufe der verborgenen Abfragen sind zusammengezählt");
});

test("Hat die Datenbank den Text einer Abfrage verloren, steht ihre Zeit trotzdem in der Tabelle", async (t) => {
  const { db, adresse } = await mitStatistik(t);
  await zurueckgesetzt(t, adresse);
  await db.query("SELECT pg_sleep(0.05) AS text_geht_verloren");
  const ohneText = (zeile) => (zeile.query?.includes("text_geht_verloren") ? { ...zeile, query: null } : zeile);

  const { zeilen } = await gemeldet(t, adresse, { liefere: ({ rows }) => ({ rows: rows.map(ohneText) }) });

  assert.ok(eineZeile(zeilen, "(Text nicht verfügbar)").gesamt >= 45);
});

test("Kundendaten in Abfragen stehen nicht in der Zusammenfassung, der Befehl selbst schon", async (t) => {
  const { db, adresse } = await mitStatistik(t);
  await db.exec("CREATE TABLE notiz (id int)");
  await zurueckgesetzt(t, adresse);
  await db.exec(`DO $$ BEGIN PERFORM '${EMAIL}'; END $$`);
  await db.exec(`COMMENT ON TABLE notiz IS '${NUMMER}'`);
  await db.exec(`LISTEN "${EMAIL}"`);
  await db.exec(`SELECT /* ${TOKEN} */ id AS mit_kommentar FROM notiz`);

  const { zeilen, alles } = await gemeldet(t, adresse);

  for (const wert of [EMAIL, NUMMER, TOKEN]) assert.ok(!alles.includes(wert), `${wert} erscheint in einer Ausgabe`);
  for (const befehl of ["DO …", "COMMENT …", "LISTEN …", "mit_kommentar"]) eineZeile(zeilen, befehl);
});

const einzeilig = (text) => text.replace(/\s+/g, " ").trim();

const GESCHWAERZT = [
  ["SET ohne Anführungszeichen", "set app.x = geheimtoken", "set …"],
  ["SET mit doppelten Anführungszeichen", 'set app.x to "kunde@x.de"', "set …"],
  ["SET mit E-Zeichenkette", String.raw`set app.x = E'a\'b+49170'`, "set …"],
  ["SET mit negativer Zahl", "set app.x = -17012345", "set …"],
  ["NOTIFY", "notify kanal, 'n@x.de'", "notify …"],
  ["COPY einer Abfrage", "copy (select 'copy@x.de') to stdout", "copy …"],
  ["CREATE TABLE mit Vorgabewert", "create temp table t(a text default 'dflt@x.de')", "create …"],
  ["DO", "DO $$ BEGIN PERFORM 'kunde@x.de'; END $$", "DO …"],
  ["COMMENT", "COMMENT ON TABLE call IS 'kunde@x.de'", "COMMENT …"],
  ["Verwaltungsbefehl hinter einem Kommentar", "/* select */ set app.x = geheimtoken", "set …"],
  ["verschachtelter Kommentar", "/* a /* b */ kunde@x.de */ select $1", "select $1"],
  ["Zeilenkommentar", "select $1 -- kunde@x.de\nfrom call", "select $1 from call"],
  ["Zeichenkette und Zahl", "select id from call where email = 'kunde@x.de' and nummer = 4917012345678", "select id from call where email = ? and nummer = ?"],
  ["Kommentarzeichen in einer Zeichenkette", "select 'a -- b', 'c /* d', from_e164 from call", "select ?, ?, from_e164 from call"],
  ["verdoppeltes Anführungszeichen", "select 'a''kunde@x.de' from call", "select ? from call"],
  ["E-Zeichenkette mit maskiertem Anführungszeichen", String.raw`select E'a\'kunde@x.de' from call`, "select ? from call"],
  ["Rückstrich am Ende einer gewöhnlichen Zeichenkette", String.raw`select 'a\', 'kunde@x.de' from call`, "select ?, ? from call"],
  ["Dollar-Zeichenkette mit Marke", "select $x$it's $$ kunde@x.de$x$ from call", "select ? from call"],
  ["E-Mail als Spaltenname", 'select $1 as "kunde@x.de"', 'select $1 as "?"'],
  ["E-Mail hinter verdoppeltem doppelten Anführungszeichen", 'select $1 as "a""kunde@x.de"', 'select $1 as "?"'],
];

for (const [name, eingabe, erwartet] of GESCHWAERZT) {
  test(`Werte aus einer Abfrage werden geschwärzt: ${name}`, () => {
    assert.equal(einzeilig(funktion("schwaerze")(eingabe)), erwartet);
  });
}

for (const [name, eingabe] of [
  ["Zeichenkette", "select 'a kunde@x.de"],
  ["Name", 'select "a kunde@x.de'],
  ["Kommentar", "select $1 /* a /* b */ kunde@x.de"],
  ["Dollar-Zeichenkette", "select $x$ kunde@x.de $y$"],
]) {
  test(`Bricht eine Abfrage mitten in einem Wert ab, wird der Rest geschwärzt: ${name}`, () => {
    const text = funktion("schwaerze")(eingabe);
    assert.ok(!text.includes("kunde"), text);
    assert.match(text, /^select\b/);
  });
}

for (const text of [
  "select from_e164 from call where id = $1",
  'select "from_e164" from "call" where id = $1',
  "insert into call (id, to_e164) values ($1, $2)",
  "update call set status = $1 where id = $2",
  "with neu as (select $1) select * from neu",
  "(select $1) union all (select $2)",
  "COMMIT",
]) {
  test(`Eine Abfrage ohne Werte bleibt unverändert lesbar: ${text}`, () => {
    assert.equal(funktion("schwaerze")(text), text);
  });
}

function pruefeAbbruch(lauf, grund) {
  assert.equal(lauf.code, 1, "der Schritt endet rot, damit kein Lastlauf ohne Messung startet");
  assert.equal(lauf.grund, grund, `Meldung: ${lauf.meldung}`);
  assert.ok(lauf.zusammenfassung.includes(grund), "der Grund steht in der Zusammenfassung");
  assert.ok(lauf.meldung.includes(grund), "der Grund steht im Protokoll");
}

test("Ohne vorgeladene Erweiterung startet kein Lastlauf", async (t) => {
  const { adresse } = await mitStatistik(t);
  const lauf = await laufe(t, "zuruecksetzen", { oeffneDatenbank: oeffnerFuer(adresse, { stoere: wirf(PROBE, "55000") }) });
  pruefeAbbruch(lauf, "abfragen_erweiterung_fehlt");
  ohneAdresse(lauf.alles);
});

test("Ist Hermes mit derselben Rolle verbunden, reicht das als Leserecht, und erst die fehlende Erweiterung bricht ab", async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  await mitVerbindung(db.adresse, async () => {
    pruefeAbbruch(await laufe(t, "zuruecksetzen", { oeffneDatenbank: oeffnerFuer(db.adresse) }), "abfragen_erweiterung_fehlt");
  });
});

test("Eine kurze Lücke in der Verbindung von Hermes bricht den Lastlauf nicht ab", async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  let gewartetMs = 0;
  let hermes;
  const warte = async (ms) => {
    gewartetMs += ms;
    if (gewartetMs < LEBENSZEICHEN_MS || hermes) return;
    hermes = new pg.Client({ connectionString: db.adresse });
    hermes.on("error", () => undefined);
    await hermes.connect();
  };
  try {
    pruefeAbbruch(await laufe(t, "zuruecksetzen", { oeffneDatenbank: oeffnerFuer(db.adresse), warte }), "abfragen_erweiterung_fehlt");
  } finally {
    await hermes?.end();
  }
});

test("Sind nur andere Rollen mit der Datenbank verbunden, startet nach höchstens 20 Sekunden kein Lastlauf", async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const verwaltung = process.env[POSTGRES_VARIABLE];
  let gewartetMs = 0;
  const warte = async (ms) => {
    gewartetMs += ms;
  };
  const lauf = await mitVerbindung(adresseFuer(verwaltung, new URL(db.adresse).pathname.slice(1)), () =>
    mitVerbindung(adresseFuer(db.adresse, new URL(verwaltung).pathname.slice(1) || "postgres"), () => laufe(t, "zuruecksetzen", { oeffneDatenbank: oeffnerFuer(db.adresse), warte })),
  );
  pruefeAbbruch(lauf, "abfragen_leserecht_fehlt");
  assert.ok(gewartetMs > LEBENSZEICHEN_MS && gewartetMs <= LESERECHT_FRIST_MS, `gewartet wird länger als ein Lebenszeichen von Hermes und höchstens 20 s, waren ${gewartetMs} ms`);
});

test("Ohne Leserecht wird die Statistik nicht zurückgesetzt, auch wenn die Rolle es dürfte", async (t) => {
  const { db, adresse } = await mitStatistik(t);
  await db.exec("CREATE EXTENSION pg_stat_statements; CREATE ROLE nur_ruecksetzen; GRANT EXECUTE ON FUNCTION pg_stat_statements_reset TO nur_ruecksetzen");
  await db.query("SELECT 1 AS fremde_messung");
  pruefeAbbruch(await laufe(t, "zuruecksetzen", { oeffneDatenbank: oeffnerFuer(adresse, { rolle: "nur_ruecksetzen" }) }), "abfragen_leserecht_fehlt");
  await db.exec("RESET ROLE");
  const { rows } = await db.query(`SELECT calls::int FROM pg_stat_statements WHERE ${IN_DIESER_DATENBANK} AND query LIKE '%fremde_messung' AND query NOT LIKE '%pg_stat_statements%'`);
  assert.deepEqual(rows, [{ calls: 1 }], "die vorhandene Messung steht noch da");
});

test("Darf die Rolle die Statistik nicht zurücksetzen, startet kein Lastlauf", async (t) => {
  const { db, adresse } = await mitStatistik(t);
  await db.exec("CREATE EXTENSION pg_stat_statements; CREATE ROLE nur_lesen; GRANT pg_read_all_stats TO nur_lesen");
  pruefeAbbruch(await laufe(t, "zuruecksetzen", { oeffneDatenbank: oeffnerFuer(adresse, { rolle: "nur_lesen" }) }), "abfragen_ruecksetzrecht_fehlt");
});

const ANLEGEN = /create\s+extension/i;
const PROBE = /^\s*select\s+1\s+from\s+pg_stat_statements\b/i;
const RUECKSETZEN = /pg_stat_statements_reset/i;
const LESEN = /pg_stat_statements(?!_reset)/i;

function wirf(muster, code) {
  return (text) => {
    if (muster.test(text)) throw Object.assign(new Error(`Treiberfehler an ${HOST} mit ${KENNWORT}`), { code });
  };
}

function ohneAdresse(alles) {
  for (const teil of [HOST, KENNWORT, "127.0.0.1"]) assert.ok(!alles.includes(teil), `${teil} erscheint in einer Ausgabe`);
}

for (const [name, code] of [["darf nicht angelegt werden", "42501"], ["wird nicht angeboten", "0A000"], ["fehlt auf dem Server", "58P01"]]) {
  test(`Die Erweiterung ${name}: kein Lastlauf, der Grund nennt die Erweiterung`, async (t) => {
    const { adresse } = await mitStatistik(t);
    const lauf = await laufe(t, "zuruecksetzen", { oeffneDatenbank: oeffnerFuer(adresse, { stoere: wirf(ANLEGEN, code) }) });
    pruefeAbbruch(lauf, "abfragen_erweiterung_fehlt");
    ohneAdresse(lauf.alles);
  });
}

for (const [schritt, muster] of [["Anlegen", ANLEGEN], ["Zurücksetzen", RUECKSETZEN]]) {
  for (const [name, code] of [["eine Zeitüberschreitung", "57014"], ["ein Neustart der Datenbank", "57P01"], ["ein Netzfehler", "EPIPE"]]) {
    test(`Beim ${schritt} ist ${name} kein fehlendes Recht`, async (t) => {
      const { adresse } = await mitStatistik(t);
      const lauf = await laufe(t, "zuruecksetzen", { oeffneDatenbank: oeffnerFuer(adresse, { stoere: wirf(muster, code) }) });
      assert.match(String(lauf.grund), /^datenbank_(nicht_erreichbar|fehler)$/, `Meldung: ${lauf.meldung}`);
      pruefeAbbruch(lauf, lauf.grund);
      ohneAdresse(lauf.alles);
    });
  }
}

test("Scheitert das Lesen nach dem Lauf, nennt die Zusammenfassung den Grund, und der Lauf behält seine Farbe", async (t) => {
  const { adresse } = await mitStatistik(t);
  await zurueckgesetzt(t, adresse);
  const lauf = await laufe(t, "melden", { oeffneDatenbank: oeffnerFuer(adresse, { stoere: wirf(LESEN, "ECONNRESET") }) });
  assert.equal(lauf.code, 0);
  assert.match(lauf.zusammenfassung, /Datenbankabfragen nicht gemessen: datenbank_nicht_erreichbar/);
  ohneAdresse(lauf.alles);
});

async function starte(t, modus, adresse) {
  const ziel = ablage(t);
  const umgebung = { ...ziel.umgebung, STAGING_DATENBANK_URL: adresse };
  if (adresse === undefined) delete umgebung.STAGING_DATENBANK_URL;
  const lauf = await skriptLauf(`${SKRIPT} ${modus}`, [process.execPath, SKRIPT, modus], { cwd: WURZEL, env: runnerUmgebung(umgebung) });
  return { code: lauf.status, meldung: lauf.stderr, grund: ziel.grund(), zusammenfassung: ziel.zusammenfassung(), alles: lauf.ausgabe + ziel.dateien() };
}

for (const [name, adresse, grund] of [
  ["Fehlt STAGING_DATENBANK_URL", undefined, "STAGING_DATENBANK_URL_fehlt"],
  ["Ist die Datenbank nicht erreichbar", UNERREICHBAR, "datenbank_nicht_erreichbar"],
  ["Schwächt die Adresse TLS ab", `${UNERREICHBAR}?sslmode=disable`, "datenbank_ohne_tls"],
]) {
  test(`${name}, bricht der Schritt vor dem Lastlauf ab und verrät die Adresse nicht`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const lauf = await starte(t, "zuruecksetzen", adresse);
    pruefeAbbruch(lauf, grund);
    ohneAdresse(lauf.alles);
  });
}

test("Ist die Datenbank nach dem Lastlauf nicht erreichbar, endet der Schritt grün, nennt den Grund und verrät die Adresse nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await starte(t, "melden", UNERREICHBAR);
  assert.equal(lauf.code, 0, lauf.meldung);
  assert.match(lauf.zusammenfassung, /Datenbankabfragen nicht gemessen: datenbank_nicht_erreichbar/);
  ohneAdresse(lauf.alles);
});

const LASTLAEUFE = artJobs(ladeLasttest());
const ABGEBROCHEN = { always: () => true, success: () => false, failure: () => false, cancelled: () => true };

function schrittMit(art, befehl) {
  const { job } = LASTLAEUFE.find((lastlauf) => lastlauf.art === art) ?? assert.fail(`der Ablauf „Lasttest“ hat einen Job für ${art}`);
  const stelle = job.steps.findIndex(({ run }) => String(run ?? "").includes(befehl));
  assert.notEqual(stelle, -1, `der Job für ${art} in lasttest.yml führt ${befehl} aus`);
  return { job, stelle, schritt: job.steps[stelle] };
}

const k6Schritt = (art) => schrittMit(art, "node scripts/last/staging.mjs k6");
const umstellSchritt = (art) => schrittMit(art, "node scripts/last/modus.mjs last");
const zugaengeVon = ({ env }) => Object.fromEntries(Object.entries(env).filter(([, wert]) => /\b(?:secrets|vars)\./.test(wert)));
const meldeSchritt = (art) => schrittMit(art, `node ${SKRIPT} melden`);

function jobAusgaben(text) {
  const paare = [...text.matchAll(/^(\w+)=(.*)$/gm)];
  return Object.fromEntries(paare.map(([, name, wert]) => [name, wert]));
}

function meldenLaeuft(art, { ausgaben, outcome, status }) {
  const { id } = k6Schritt(art).schritt;
  assert.ok(id, "der Schritt des Lastlaufs hat eine id, damit das Melden seine Ausgabe lesen kann");
  const steps = { [id]: { outcome, conclusion: outcome, outputs: jobAusgaben(ausgaben) } };
  return laeuft(meldeSchritt(art).schritt.if, { ...VON_HAND(art), steps }, status);
}

async function lastlaufMitAusgaben(t, art, fall) {
  const { umgebung } = ablage(t);
  const lies = () => (existsSync(umgebung.GITHUB_OUTPUT) ? readFileSync(umgebung.GITHUB_OUTPUT, "utf8") : "");
  let beimStart;
  const lauf = await starteLauf(t, { art, umgebung: { GITHUB_OUTPUT: umgebung.GITHUB_OUTPUT }, beiK6: () => (beimStart = lies()), ...fall });
  return { ...lauf, beimStart, amEnde: lies() };
}

for (const art of STAGING_ARTEN) {
  test(`Lastlauf ${art}: ist k6 gestartet, werden die teuersten Abfragen gemeldet, auch wenn k6 rot endet oder der Lauf abgebrochen wird`, async (t) => {
    const { beimStart, amEnde } = await lastlaufMitAusgaben(t, art);
    assert.ok(k6Schritt(art).stelle < meldeSchritt(art).stelle, "gemeldet wird nach dem Lastlauf");
    assert.ok(meldenLaeuft(art, { ausgaben: beimStart, outcome: "success", status: GRUEN }), "grün");
    assert.ok(meldenLaeuft(art, { ausgaben: amEnde, outcome: "failure", status: ROT }), "rot");
    assert.ok(meldenLaeuft(art, { ausgaben: beimStart, outcome: "cancelled", status: ABGEBROCHEN }), "während k6 abgebrochen");
  });

  test(`Lastlauf ${art}: endet er in der Vorabprüfung, ist nichts gemessen und nichts zu melden`, async (t) => {
    const { k6, amEnde } = await lastlaufMitAusgaben(t, art, { staging: { anrufe: "echt" } });
    assert.deepEqual(k6, []);
    assert.ok(!meldenLaeuft(art, { ausgaben: amEnde, outcome: "failure", status: ROT }), "rot");
    assert.ok(!meldenLaeuft(art, { ausgaben: "", outcome: "cancelled", status: ABGEBROCHEN }), "während der Vorabprüfung abgebrochen");
    assert.ok(!meldenLaeuft(art, { ausgaben: "", outcome: "skipped", status: ROT }), "ein früherer Schritt scheitert");
  });
}

test("Lastlauf gegen Staging: die teuersten Abfragen nennen, was während k6 lief, aber nicht das Zählen des Bestands davor", async (t) => {
  const { db, adresse } = await mitStatistik(t);
  await db.exec("CREATE TABLE account (tenant_id text, email text); CREATE TABLE call (id text)");
  await db.exec("INSERT INTO account VALUES ('mandant-0', 'k6-bestand-0@last.invalid'); INSERT INTO call VALUES ('anruf-0')");
  const { meldung, k6 } = await starteLauf(t, {
    art: "last",
    oeffneDatenbank: oeffnerFuer(adresse, { mitBestand: true }),
    beiK6: () => db.query("SELECT 1 AS im_lauf"),
  });
  assert.equal(meldung, K6_GESTARTET.message);
  assert.deepEqual(k6[0].bestandskunden.bereiche, [{ ab: 0, kunden: 1 }], "der Bestand wurde gezählt");

  const { zeilen } = await gemeldet(t, adresse);

  assert.equal(eineZeile(zeilen, "im_lauf").aufrufe, 1);
  const texte = zeilen.map(({ text }) => text).join("\n");
  assert.doesNotMatch(texte, /\bFROM (?:account|call)\b/i);
});

for (const art of STAGING_ARTEN) {
  test(`Lastlauf ${art}: die Datenbankadresse bekommen nur das Einspielen des Bestands, das Umstellen, der Lastlauf und das Melden danach`, () => {
    const nurAdresse = { STAGING_DATENBANK_URL: "${{ secrets.STAGING_DATENBANK_URL }}" };
    const { job, schritt: k6 } = k6Schritt(art);
    const { schritt: melden } = meldeSchritt(art);
    assert.equal(k6.env.STAGING_DATENBANK_URL, nurAdresse.STAGING_DATENBANK_URL);
    assert.deepEqual(melden.env, nurAdresse);
    const { schritt: umstellen } = umstellSchritt(art);
    assert.deepEqual(zugaengeVon(umstellen), zugaengeVon(k6), "das Umstellen kennt dieselben Zugänge wie der Lastlauf, sonst nennt es nicht alle fehlenden auf einmal");
    const uebrige = { ...job, steps: job.steps.filter((schritt) => !spieltEin(schritt) && ![umstellen, k6, melden].includes(schritt)) };
    assert.ok(!JSON.stringify(uebrige).includes("STAGING_DATENBANK_URL"), "weder der Job noch ein anderer Schritt kennt die Adresse, sonst nennt ein früherer Schritt nur diesen einen fehlenden Zugang");
  });
}
