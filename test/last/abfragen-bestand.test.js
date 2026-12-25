import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { fuehreAbfragenAus } from "../../scripts/last/abfragen.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { eineZeile, tabelle } from "../helpers/abfragen-tabelle.js";
import { GRUEN, laeuft, laufendeSchritte, ROT, runnerUmgebung, textMitAusdruecken, workflow } from "../helpers/workflow-ausdruck.js";
import { neuePglite } from "../pglite-helfer.js";

const SKRIPT = "scripts/last/abfragen.mjs";
const SKRIPT_PFAD = fileURLToPath(new URL(`../../${SKRIPT}`, import.meta.url));
const KENNWORT = "abfragen-kennwort-nur-im-test";
const UNERREICHBAR = `postgres://hermes:${KENNWORT}@127.0.0.1:1/hermes`;
const ZEITGRENZE_MS = 120_000;
const HOECHSTENS_ZEILEN = 20;
const VERBORGEN = "<insufficient privilege>";
const OHNE_TEXT = "(Text nicht verfügbar)";
const EMAIL = "kunde@x.de";
const NUMMER = "4917012345678";
const TOKEN = "geheimtoken";

const STATISTIK = `CREATE TABLE pg_stat_statements (
  userid oid, dbid oid, toplevel bool, queryid bigint, query text, plans bigint DEFAULT 0, calls bigint,
  total_exec_time float8, min_exec_time float8, max_exec_time float8, mean_exec_time float8, stddev_exec_time float8, rows bigint DEFAULT 0)`;
const EINTRAGEN = `INSERT INTO pg_stat_statements (dbid, query, calls, total_exec_time, max_exec_time, mean_exec_time)
  SELECT oid, $1::text, $2::bigint, $3::float8, $4::float8, $3::float8 / $2::bigint FROM pg_database WHERE datname = current_database()`;

const statistik = await neuePglite();
await statistik.exec(STATISTIK);

async function datenbankMit(abfragen) {
  await statistik.exec("DELETE FROM pg_stat_statements");
  for (const eintrag of abfragen) await statistik.query(EINTRAGEN, eintrag);
  return { abfrage: (text, werte) => statistik.query(text, werte), schliessen: async () => undefined };
}

function runner(t) {
  const ordner = mkdtempSync(path.join(tmpdir(), "hermes-abfragen-bestand-"));
  t.after(() => rmSync(ordner, { recursive: true, force: true }));
  return ordner;
}

const zusammenfassungIn = (ordner) => path.join(ordner, "zusammenfassung.md");
const lies = (datei) => (existsSync(datei) ? readFileSync(datei, "utf8") : "");
const teilDatei = (ordner, teil) => path.join(ordner, "abfragen", `teil-${teil}.json`);

async function legeAb(ordner, teil, abfragen) {
  const datenbank = await datenbankMit(abfragen);
  const vorher = process.cwd();
  process.chdir(ordner);
  try {
    const umgebung = { STAGING_DATENBANK_URL: UNERREICHBAR, TEIL: String(teil), GITHUB_STEP_SUMMARY: zusammenfassungIn(ordner) };
    const code = await fuehreAbfragenAus("ablegen", { umgebung, oeffneDatenbank: async () => datenbank, ausgabe: () => undefined });
    assert.equal(code, 0, "das Ablegen endet grün");
  } finally {
    process.chdir(vorher);
  }
  assert.ok(existsSync(teilDatei(ordner, teil)), `Teil ${teil} legt seine Messung unter abfragen/teil-${teil}.json ab, Zusammenfassung: ${lies(zusammenfassungIn(ordner))}`);
}

async function starte(ordner, modus, umgebung) {
  const lauf = await skriptLauf(`${SKRIPT} ${modus}`, [process.execPath, SKRIPT_PFAD, modus], {
    cwd: ordner,
    env: runnerUmgebung({ GITHUB_STEP_SUMMARY: zusammenfassungIn(ordner), ...umgebung }),
  });
  const zusammenfassung = lies(zusammenfassungIn(ordner));
  return { code: lauf.status, zusammenfassung, alles: lauf.ausgabe + zusammenfassung };
}

async function fasseZusammen(ordner, teile) {
  const lauf = await starte(ordner, "zusammenfassen", { TEILE: JSON.stringify(teile) });
  assert.equal(lauf.code, 0, `die Tabelle ändert die Farbe des Laufs nicht, Ausgabe: ${lauf.alles}`);
  return lauf.zusammenfassung;
}

test("Dieselbe Abfrage aus zwei Teilen des Bestands steht in einer Zeile, mit allen Aufrufen, der Summe der Zeiten und der höchsten Zeit", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ordner = runner(t);
  await legeAb(ordner, 0, [["select id from call where id = $1", 3, 30, 20]]);
  await legeAb(ordner, 1, [["select id from call where id = $1", 2, 20, 15]]);

  const zusammenfassung = await fasseZusammen(ordner, [0, 1]);

  assert.deepEqual(tabelle(zusammenfassung), [{ text: "select id from call where id = $1", aufrufe: 5, gesamt: 50, mittel: 10, hoechste: 20 }]);
  assert.doesNotMatch(zusammenfassung, /ohne Messung/, "alle Teile sind gemessen");
});

test("Eine Abfrage, die in keinem Teil unter den ersten 20 ist, in der Summe aber am teuersten, steht oben in der Tabelle", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ordner = runner(t);
  for (const teil of [0, 1]) {
    const teurere = Array.from({ length: HOECHSTENS_ZEILEN }, (_, nummer) => [`select nur_teil_${teil}_${nummer} from call`, 1, 100 + nummer, 100 + nummer]);
    await legeAb(ordner, teil, [...teurere, ["select in_jedem_teil from call", 1, 90, 90]]);
  }

  const zeilen = tabelle(await fasseZusammen(ordner, [0, 1]));

  assert.equal(zeilen.length, HOECHSTENS_ZEILEN);
  assert.deepEqual(zeilen[0], { text: "select in_jedem_teil from call", aufrufe: 2, gesamt: 180, mittel: 90, hoechste: 90 });
  const zeiten = zeilen.map(({ gesamt }) => gesamt);
  assert.deepEqual(zeiten, [...zeiten].sort((a, b) => b - a), "die teuerste Abfrage steht zuerst");
});

test("Zwei lange Abfragen, die sich erst nach dem gekürzten Text unterscheiden, bleiben zwei Zeilen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ordner = runner(t);
  const spalten = Array.from({ length: 40 }, (_, nummer) => `spalte_${nummer}`).join(", ");
  await legeAb(ordner, 0, [[`select ${spalten} from call`, 1, 30, 30]]);
  await legeAb(ordner, 1, [[`select ${spalten} from tenant`, 1, 20, 20]]);

  assert.deepEqual(tabelle(await fasseZusammen(ordner, [0, 1])).map(({ gesamt }) => gesamt), [30, 20]);
});

test("Verborgene und verlorene Abfragetexte aus mehreren Teilen erscheinen als je eine Zeile mit ihrem Hinweis", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ordner = runner(t);
  for (const teil of [0, 1]) await legeAb(ordner, teil, [[VERBORGEN, 1, 30, 30], [null, 1, 10, 10]]);

  const zeilen = tabelle(await fasseZusammen(ordner, [0, 1]));

  assert.equal(zeilen.length, 2);
  assert.equal(eineZeile(zeilen, VERBORGEN).gesamt, 60);
  assert.equal(eineZeile(zeilen, OHNE_TEXT).gesamt, 20);
});

test("Teile ohne Messung stehen mit ihrer Nummer unter der Tabelle", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ordner = runner(t);
  for (const teil of [0, 1, 2, 10]) await legeAb(ordner, teil, [["select id from call", 1, 10, 10]]);

  const zusammenfassung = await fasseZusammen(ordner, [0, 1, 2, 3, 4, 10]);

  assert.equal(eineZeile(tabelle(zusammenfassung), "select id").aufrufe, 4);
  assert.equal(zusammenfassung.trim().split("\n").at(-1), "Teile ohne Messung: 3, 4");
});

test("Hat kein Teil gemessen, nennt die Zusammenfassung nur die Teile ohne Messung", { timeout: ZEITGRENZE_MS }, async (t) => {
  assert.equal((await fasseZusammen(runner(t), [0, 1])).trim(), "Teile ohne Messung: 0, 1");
});

test("Eine beim Schreiben abgebrochene Messung zählt als Teil ohne Messung, die übrigen Teile stehen trotzdem da", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ordner = runner(t);
  for (const teil of [0, 1]) await legeAb(ordner, teil, [["select id from call", 1, 10, 10]]);
  truncateSync(teilDatei(ordner, 1), Math.floor(statSync(teilDatei(ordner, 1)).size / 2));

  const zusammenfassung = await fasseZusammen(ordner, [0, 1]);

  assert.equal(eineZeile(tabelle(zusammenfassung), "select id").aufrufe, 1);
  assert.match(zusammenfassung, /^Teile ohne Messung: 1$/m);
});

test("Ist die Datenbank nach einem Teil nicht erreichbar, bleibt der Teil grün, nennt den Grund und zählt als Teil ohne Messung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ordner = runner(t);
  const lauf = await starte(ordner, "ablegen", { STAGING_DATENBANK_URL: UNERREICHBAR, TEIL: "0" });
  assert.equal(lauf.code, 0, lauf.alles);
  assert.match(lauf.zusammenfassung, /Datenbankabfragen nicht gemessen: datenbank_nicht_erreichbar/);
  for (const teil of [KENNWORT, "127.0.0.1"]) assert.ok(!lauf.alles.includes(teil), `${teil} erscheint in einer Ausgabe`);
  assert.ok(!existsSync(teilDatei(ordner, 0)), "ohne Messung gibt es keine Datei");
  assert.match(await fasseZusammen(ordner, [0]), /^Teile ohne Messung: 0$/m);
});

const MIT_KUNDENDATEN = [
  ["SET", `set app.x to "${EMAIL}"`, "set …"],
  ["DO", `DO $$ BEGIN PERFORM '${EMAIL}'; END $$`, "DO …"],
  ["COMMENT", `COMMENT ON TABLE call IS '${NUMMER}'`, "COMMENT …"],
  ["ein Kommentar", `select /* ${TOKEN} */ id from call`, "from call"],
  ["eine Zahl", `select id from call where nummer = ${NUMMER}`, "from call"],
  ["eine E-Zeichenkette", String.raw`select E'a\'${EMAIL}' from call`, "from call"],
  ["eine über zwei Zeilen fortgesetzte E-Zeichenkette", `select E'a'\n'b\\'${EMAIL}' from call`, "select"],
];

for (const [name, abfrage, lesbar] of MIT_KUNDENDATEN) {
  test(`Kundendaten stehen weder in der abgelegten Datei noch in der Tabelle: ${name}`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const ordner = runner(t);
    await legeAb(ordner, 0, [[abfrage, 1, 10, 10]]);
    const datei = readFileSync(teilDatei(ordner, 0), "utf8");
    const zusammenfassung = await fasseZusammen(ordner, [0]);
    for (const wert of [EMAIL, NUMMER, TOKEN]) {
      assert.ok(!datei.includes(wert), `${wert} steht in der abgelegten Datei`);
      assert.ok(!zusammenfassung.includes(wert), `${wert} steht in der Zusammenfassung`);
    }
    eineZeile(tabelle(zusammenfassung), lesbar);
  });
}

const { anlegen: ANLEGEN, abschliessen: ABSCHLIESSEN } = workflow("bestand.yml").jobs;
const ABGEBROCHEN = { always: () => true, success: () => false, failure: () => false, cancelled: () => true };
const ENDEN = Object.entries({ grün: GRUEN, rot: ROT, abgebrochen: ABGEBROCHEN });

function schritt(job, name, passt) {
  const stelle = job.steps.findIndex(passt);
  assert.notEqual(stelle, -1, `bestand.yml hat den Schritt: ${name}`);
  return { stelle, ...job.steps[stelle] };
}

const mitBefehl = (job, befehl) => schritt(job, befehl, ({ run }) => String(run ?? "").includes(befehl));
const mitAction = (job, action) => schritt(job, action, ({ uses }) => String(uses ?? "").startsWith(`${action}@`));

const schritteDesTeils = () => ({
  vorher: mitBefehl(ANLEGEN, `node ${SKRIPT} zuruecksetzen`),
  teil: mitBefehl(ANLEGEN, "node scripts/last/bestand.mjs teil"),
  ablegen: mitBefehl(ANLEGEN, `node ${SKRIPT} ablegen`),
  hochladen: mitAction(ANLEGEN, "actions/upload-artifact"),
});

const schritteDesAbschlusses = () => ({
  laden: mitAction(ABSCHLIESSEN, "actions/download-artifact"),
  zusammenfassen: mitBefehl(ABSCHLIESSEN, `node ${SKRIPT} zusammenfassen`),
});

function kontext(teil, abfragenId, outcome = "success") {
  return { matrix: { teil }, needs: { vorbereiten: { outputs: { teile: "[0,1]" } } }, steps: { [abfragenId]: { outcome, conclusion: outcome } } };
}

test("Jeder Teil des Bestands misst sich selbst und sichert seine Messung, auch wenn er rot endet oder abbricht", () => {
  const { vorher, teil, ablegen, hochladen } = schritteDesTeils();
  assert.ok(vorher.stelle < teil.stelle && teil.stelle < ablegen.stelle && ablegen.stelle < hochladen.stelle, "zurücksetzen, anlegen, ablegen, hochladen");
  for (const [ende, status] of ENDEN) {
    for (const danach of [ablegen, hochladen]) assert.ok(laeuft(danach.if, kontext(0, vorher.id), status), `Teil endet ${ende}: ${danach.name} läuft`);
  }
  assert.equal(hochladen["continue-on-error"], true, "ein Fehler beim Hochladen stoppt die übrigen Teile nicht");
  assert.equal(hochladen.with.overwrite, true, "ein wiederholter Teil ersetzt seine erste Messung, statt am vorhandenen Namen zu scheitern");
});

test("Lässt sich nicht messen, bricht der Teil vor seinem ersten Kunden ab", () => {
  const { vorher, teil, ablegen } = schritteDesTeils();
  assert.ok(!vorher["continue-on-error"], "ein gescheitertes Zurücksetzen macht den Teil rot");
  assert.ok(laeuft(vorher.if, kontext(0, vorher.id), GRUEN), "das Zurücksetzen läuft in jedem Teil");
  const danach = laufendeSchritte(ANLEGEN, kontext(0, vorher.id, "failure"), ROT);
  for (const { stelle, name } of [teil, ablegen]) assert.ok(!danach.includes(ANLEGEN.steps[stelle]), `${name} läuft nicht`);
});

test("Der Abschluss zeigt die Tabelle auch, wenn er selbst rot ist oder das Laden der Messungen scheitert", () => {
  const { laden, zusammenfassen } = schritteDesAbschlusses();
  assert.ok(laden.stelle < zusammenfassen.stelle, "erst laden, dann zusammenfassen");
  for (const [ende, status] of ENDEN) {
    for (const danach of [laden, zusammenfassen]) assert.ok(laeuft(danach.if, kontext(), status), `Abschluss ${ende}: ${danach.name} läuft`);
  }
  assert.equal(laden["continue-on-error"], true, "fehlende Messungen machen den Abschluss nicht rot");
});

function dateienUnter(ordner, pfad) {
  const ziel = path.join(ordner, pfad);
  assert.ok(existsSync(ziel), `der hochgeladene Pfad ${pfad} existiert nach dem Ablegen`);
  return statSync(ziel).isDirectory() ? readdirSync(ziel).map((name) => path.join(ziel, name)) : [ziel];
}

test("Was jeder Teil auf seinem Runner ablegt, findet der Abschluss auf seinem eigenen wieder", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { vorher, ablegen, hochladen } = schritteDesTeils();
  const { laden, zusammenfassen } = schritteDesAbschlusses();
  const abschluss = runner(t);
  const zielOrdner = path.join(abschluss, laden.with.path ?? ".");
  mkdirSync(zielOrdner, { recursive: true });
  assert.equal(laden.with["merge-multiple"], true, "die Messungen aller Teile landen in einem Ordner");
  const anfang = laden.with.pattern.replace(/\*$/, "");
  const namen = new Set();
  for (const teil of [0, 1]) {
    const werte = kontext(teil, vorher.id);
    const teilRunner = runner(t);
    await legeAb(teilRunner, textMitAusdruecken(ablegen.env.TEIL, werte), [["select id from call", 1, 10, 10]]);
    const name = textMitAusdruecken(hochladen.with.name, werte);
    assert.ok(name.startsWith(anfang), `der Abschluss lädt ${name}`);
    namen.add(name);
    for (const datei of dateienUnter(teilRunner, textMitAusdruecken(hochladen.with.path, werte).trim())) copyFileSync(datei, path.join(zielOrdner, path.basename(datei)));
  }
  assert.equal(namen.size, 2, "jeder Teil hat seinen eigenen Namen");

  const lauf = await starte(abschluss, "zusammenfassen", { TEILE: textMitAusdruecken(zusammenfassen.env.TEILE, kontext()) });

  assert.equal(lauf.code, 0, lauf.alles);
  assert.equal(eineZeile(tabelle(lauf.zusammenfassung), "select id").aufrufe, 2);
  assert.doesNotMatch(lauf.zusammenfassung, /ohne Messung/);
});
