import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { basename } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { adresseFuer, adresseOderUeberspringen, hauptversionLautSquawk, mitVerbindung, POSTGRES_VARIABLE } from "./echtes-postgres.js";

const SCHALTER = "HERMES_TESTDATENBANK";
const PROZESS = "HERMES_TESTDATENBANK_PROZESS";
const KIND = fileURLToPath(new URL("./testdatenbank-auf-postgres-kind.js", import.meta.url));
const PGLITE_TESTS = fileURLToPath(new URL("./pglite-helfer.test.js", import.meta.url));
const ZEITGRENZE_MS = 120_000;
const VERSIONSTEILER = 10_000;
const NUR_POSTGRES = { [SCHALTER]: "postgres" };
const TESTS_MIT_KOPIEN = ["hermes-auf-pglite-neustart", "pglite-bestand", "retention"].map((name) => fileURLToPath(new URL(`./${name}.test.js`, import.meta.url)));
const ECHTES_POSTGRES_TESTS = fileURLToPath(new URL("./postgres-echt.test.js", import.meta.url));
const LAEUFE = { "mit HERMES_TESTDATENBANK=postgres": NUR_POSTGRES, "ohne den Schalter": { [SCHALTER]: undefined } };
const ALTER_NAME_BYTES = 6;
const KOPIERWEGE = ["clone", "dumpDataDir"];
const HOECHSTDAUER_TESTS = fileURLToPath(new URL("../anrufe/hoechstdauer-gedeckelte-endzeit.test.js", import.meta.url));
const GESTELLT_MS = Date.parse("2031-05-04T03:02:01.234Z");
const SPAETER_MS = Date.parse("2031-05-04T05:02:01.567Z");
const alleZeiten = (ms) => ({ jetzt: ms, uhr: ms, spaltenwert: ms, in_funktion: ms });

function umgebungMit(zusatz) {
  const ungeerbt = { NODE_TEST_CONTEXT: undefined, __STRYKER_ACTIVE_MUTANT__: undefined, [PROZESS]: undefined };
  const umgebung = { ...process.env, NODE_ENV: "test", ...ungeerbt, ...zusatz };
  return Object.fromEntries(Object.entries(umgebung).filter(([, wert]) => wert !== undefined));
}

async function testprozess(t, zusatz = NUR_POSTGRES) {
  const abbruch = new AbortController();
  const kind = spawn(process.execPath, [KIND], {
    env: umgebungMit(zusatz),
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    serialization: "advanced",
    signal: abbruch.signal,
    killSignal: "SIGKILL",
  });
  let fehlerausgabe = "";
  kind.stderr.setEncoding("utf8");
  kind.stderr.on("data", (stueck) => {
    fehlerausgabe += stueck;
  });
  kind.on("error", () => undefined);
  const ende = new Promise((erfuellen) => {
    kind.once("close", (code, signal) => erfuellen({ code, signal }));
  });
  const abschiessen = () => {
    abbruch.abort();
    return ende;
  };
  t.after(abschiessen);
  const vorzeitig = ende.then(({ code, signal }) => {
    throw new Error(`Testprozess endete vorzeitig (${code ?? signal}):\n${fehlerausgabe}`);
  });
  vorzeitig.catch(() => undefined);

  async function antwortAuf(id) {
    for await (const [meldung] of on(kind, "message", { signal: t.signal })) {
      if (meldung.id !== id) continue;
      if (meldung.fehler) throw new Error(meldung.fehler);
      return meldung.ergebnis;
    }
  }
  async function frage(art, angaben = {}) {
    const id = randomUUID();
    const antwort = antwortAuf(id);
    kind.send({ id, art, ...angaben });
    return Promise.race([antwort, vorzeitig]);
  }
  await Promise.race([once(kind, "message", { signal: t.signal }), vorzeitig]);
  return {
    nummer: kind.pid,
    frage,
    abschiessen,
    async beenden() {
      await frage("beenden");
      assert.deepEqual(await ende, { code: 0, signal: null }, fehlerausgabe);
    },
  };
}

async function testdateiLaufenLassen(datei, zusatz, optionen = []) {
  const kind = spawn(process.execPath, ["--test", "--test-reporter=tap", ...optionen, datei], { env: umgebungMit(zusatz), timeout: ZEITGRENZE_MS });
  let ausgabe = "";
  for (const strom of [kind.stdout, kind.stderr]) {
    strom.setEncoding("utf8");
    strom.on("data", (stueck) => {
      ausgabe += stueck;
    });
  }
  const [code] = await once(kind, "close");
  const anzahl = (art) => Number(new RegExp(`^# ${art} (\\d+)$`, "m").exec(ausgabe)?.[1]);
  return { code, ausgabe, bestanden: anzahl("pass"), uebersprungen: anzahl("skipped") };
}

const abfrage = (adresse, text, werte) => mitVerbindung(adresse, async (verbindung) => (await verbindung.query(text, werte)).rows);

async function vorhandene(adresse, namen) {
  const zeilen = await abfrage(adresse, "SELECT datname FROM pg_database WHERE datname = ANY($1)", [namen]);
  return new Set(zeilen.map(({ datname }) => datname));
}

async function verbindungenJeDatenbank(adresse, namen) {
  const zeilen = await abfrage(adresse, "SELECT datname, count(*)::int AS anzahl FROM pg_stat_activity WHERE datname = ANY($1) AND backend_type = 'client backend' GROUP BY datname", [namen]);
  return Object.fromEntries(zeilen.map(({ datname, anzahl }) => [datname, anzahl]));
}

async function bisNiemandVerbundenIst(t, adresse, name) {
  while (Object.keys(await verbindungenJeDatenbank(adresse, [name])).length > 0) t.signal.throwIfAborted();
}

async function vorlagenLoeschen(adresse, namen) {
  for (const name of namen) await mitVerbindung(adresse, (verbindung) => verbindung.query(`DROP DATABASE IF EXISTS "${name}"`));
}

async function datenbankenVon(adresse, { nummer }) {
  const zeilen = await abfrage(adresse, "SELECT datname FROM pg_database WHERE starts_with(datname, $1)", [`hermes_pg_${nummer}_`]);
  return zeilen.map(({ datname }) => datname);
}

function proberolle(t, adresse, zweck) {
  const rolle = `hermes_probe_${zweck}_${process.pid}`;
  const prozesse = new Set();
  t.after(async () => {
    const datenbanken = (await Promise.all([...prozesse].map((prozess) => datenbankenVon(adresse, prozess)))).flat();
    await mitVerbindung(adresse, async (verbindung) => {
      for (const name of datenbanken) await verbindung.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await verbindung.query(`DROP ROLE IF EXISTS ${rolle}`);
    });
  });
  const oeffnen = (prozess) => {
    prozesse.add(prozess);
    return prozess.frage("oeffnen");
  };
  return { rolle, oeffnen };
}

const rolleBenutzen = (rolle) => `CREATE ROLE ${rolle} NOLOGIN NOSUPERUSER NOBYPASSRLS; -- CREATE ROLE im Kommentar
  CREATE TABLE eigentum (wert text);
  GRANT SELECT, INSERT ON eigentum TO ${rolle};
  SET ROLE ${rolle};
  INSERT INTO eigentum VALUES ('DROP ROLE; bleibt Text');
  SELECT current_user::text AS rolle, wert FROM eigentum`;

const vorhandeneRollen = (adresse, rolle) => abfrage(adresse, "SELECT rolname FROM pg_roles WHERE rolname = $1", [rolle]);

const mitPostgres = (name, arbeit) =>
  test(name, { timeout: ZEITGRENZE_MS }, async (t) => {
    const adresse = adresseOderUeberspringen(t);
    if (adresse) await arbeit(t, adresse);
  });

mitPostgres("Mit HERMES_TESTDATENBANK=postgres antwortet das echte Postgres und nicht PGlite", async (t) => {
  const prozess = await testprozess(t);
  await prozess.frage("oeffnen");
  const [{ server_version_num: version }] = await prozess.frage("abfragen", { text: "SHOW server_version_num" });
  assert.equal(Math.floor(Number(version) / VERSIONSTEILER), hauptversionLautSquawk());
  await prozess.beenden();
});

mitPostgres("Die Tests der Testhilfe sind auch auf Postgres grün, außer denen über PGlite-Vorlagendateien", async () => {
  const { code, ausgabe, bestanden, uebersprungen } = await testdateiLaufenLassen(PGLITE_TESTS, NUR_POSTGRES, ["--test-skip-pattern=^Vorlagen:"]);
  assert.equal(code, 0, ausgabe);
  assert.ok(bestanden > 0, ausgabe);
  assert.equal(uebersprungen, 0, ausgabe);
});

mitPostgres("Abfragen liefern auf Postgres dieselben Werte, Typen und Zähler wie auf PGlite", async (t) => {
  const [postgres, pglite] = await Promise.all([testprozess(t), testprozess(t, { [SCHALTER]: undefined })]);
  await Promise.all([postgres.frage("oeffnen"), pglite.frage("oeffnen")]);
  assert.deepEqual(await postgres.frage("vergleichswerte"), await pglite.frage("vergleichswerte"));
  await Promise.all([postgres.beenden(), pglite.beenden()]);
});

mitPostgres("Eine Transaktion hält andere Abfragen auf und hinterlässt nach rollback oder Fehler nichts", async (t) => {
  const prozess = await testprozess(t);
  await prozess.frage("oeffnen");
  assert.deepEqual(await prozess.frage("transaktionen"), { waehrenddessen: 2, beendet: true, nachRollback: 2, fehler: "Absicht", nachFehler: 2 });
  await prozess.beenden();
});

mitPostgres("Zwei gleichzeitig gestartete Testprozesse mit derselben noch fehlenden Vorlage sehen nur ihre eigenen Zeilen", async (t, adresse) => {
  const auftrag = { name: `probe-gleichzeitig-${process.pid}`, tabelle: "probe", teile: ["eins"] };
  const vorlagen = new Set();
  t.after(() => vorlagenLoeschen(adresse, vorlagen));
  const prozesse = await Promise.all([testprozess(t), testprozess(t)]);
  const angelegt = await Promise.all(prozesse.map((prozess) => prozess.frage("ausVorlage", auftrag)));
  for (const { vorlage } of angelegt) vorlagen.add(vorlage);
  assert.equal(vorlagen.size, 1, "beide Prozesse müssen dieselbe Vorlage benutzen");
  assert.notEqual(angelegt[0].datenbank, angelegt[1].datenbank);
  await Promise.all(prozesse.map((prozess, nummer) => prozess.frage("abfragen", { text: `INSERT INTO probe VALUES (${nummer})` })));
  const gelesen = await Promise.all(prozesse.map((prozess) => prozess.frage("abfragen", { text: "SELECT wert FROM probe" })));
  assert.deepEqual(gelesen, [[{ wert: 0 }], [{ wert: 1 }]]);
  await Promise.all(prozesse.map((prozess) => prozess.beenden()));
});

mitPostgres("Die Datenbank eines abgeschossenen Testprozesses ist nach dem nächsten Lauf weg, benutzte Datenbanken bleiben", async (t, adresse) => {
  const [tot, totAberBenutzt, lebend] = await Promise.all([testprozess(t), testprozess(t), testprozess(t)]);
  const [rest, benutzt, laufend] = await Promise.all([tot, totAberBenutzt, lebend].map((prozess) => prozess.frage("oeffnen")));
  const alle = [rest, benutzt, laufend];
  assert.equal((await vorhandene(adresse, alle)).size, alle.length, `jeder Testprozess braucht eine eigene Datenbank auf dem Server, erhalten: ${alle}`);
  await mitVerbindung(adresseFuer(adresse, benutzt), async () => {
    const enden = await Promise.all([tot.abschiessen(), totAberBenutzt.abschiessen()]);
    assert.deepEqual(enden.map(({ signal }) => signal), ["SIGKILL", "SIGKILL"]);
    await bisNiemandVerbundenIst(t, adresse, rest);
    await (await testprozess(t)).beenden();
    assert.deepEqual(await vorhandene(adresse, alle), new Set([benutzt, laufend]));
  });
  await bisNiemandVerbundenIst(t, adresse, benutzt);
  await (await testprozess(t)).beenden();
  assert.deepEqual(await vorhandene(adresse, alle), new Set([laufend]));
  await lebend.beenden();
  assert.deepEqual(await vorhandene(adresse, alle), new Set());
});

mitPostgres("Drei offene Testdatenbanken halten je genau eine Verbindung", async (t, adresse) => {
  const prozess = await testprozess(t);
  const namen = await Promise.all([prozess.frage("oeffnen"), prozess.frage("oeffnen"), prozess.frage("oeffnen")]);
  await prozess.frage("transaktionen");
  assert.deepEqual(await verbindungenJeDatenbank(adresse, namen), Object.fromEntries(namen.map((name) => [name, 1])));
  await prozess.beenden();
});

mitPostgres("close() löscht die Testdatenbank, ein zweiter Aufruf stört nicht", async (t, adresse) => {
  const prozess = await testprozess(t);
  const name = await prozess.frage("oeffnen");
  assert.deepEqual(await vorhandene(adresse, [name]), new Set([name]));
  const { vorher, nachher, danach } = await prozess.frage("schliessen");
  assert.deepEqual([vorher, nachher], [false, true]);
  assert.match(danach, /geschlossen/);
  assert.deepEqual(await vorhandene(adresse, [name]), new Set());
  await prozess.beenden();
});

mitPostgres("Gleiche Schlüsselteile teilen eine Vorlage, andere bekommen eine eigene, ein aktiver Mutant baut immer frisch", async (t, adresse) => {
  const name = `probe-schluessel-${process.pid}`;
  const angelegt = [];
  t.after(() => vorlagenLoeschen(adresse, angelegt.map(({ vorlage }) => vorlage)));
  const prozess = await testprozess(t);
  const holen = async (tabelle, teile, mutant = false) => {
    const ergebnis = await prozess.frage("ausVorlage", { name, tabelle, teile, mutant });
    angelegt.push(ergebnis);
    return ergebnis;
  };
  const erste = await holen("aus_erstem_bau", ["eins"]);
  const gleiche = await holen("nicht_gebaut", ["eins"]);
  const andere = await holen("andere_teile", ["zwei"]);
  assert.match(erste.vorlage, /^hermes_vorlage_/);
  assert.equal(gleiche.vorlage, erste.vorlage);
  assert.deepEqual(gleiche.tabellen, ["aus_erstem_bau"]);
  assert.notEqual(andere.vorlage, erste.vorlage);
  assert.deepEqual(andere.tabellen, ["andere_teile"]);
  assert.deepEqual(await vorhandene(adresse, [erste.vorlage, andere.vorlage]), new Set([erste.vorlage, andere.vorlage]));

  const mutant = await holen("unter_mutant", ["eins"], true);
  assert.deepEqual(mutant.tabellen, ["unter_mutant"]);
  assert.doesNotMatch(mutant.vorlage, /^hermes_vorlage_/);
  await prozess.beenden();
  assert.deepEqual(await vorhandene(adresse, [mutant.vorlage]), new Set(), "der Prozess löscht die Vorlage des Mutanten am Ende selbst");
});

mitPostgres("Hermes im Kindprozess läuft auf Postgres in einer Datenbank mit der Nummer des Testprozesses", async (t) => {
  const prozess = await testprozess(t);
  assert.match(await prozess.frage("hermesImKind"), new RegExp(`^hermes_pg_${prozess.nummer}_[0-9a-f]+$`));
  await prozess.beenden();
});

mitPostgres("Mit vorgestellter Uhr endet und bucht Hermes einen Anruf auf Postgres genau wie auf PGlite", async () => {
  const { code, ausgabe, bestanden, uebersprungen } = await testdateiLaufenLassen(HOECHSTDAUER_TESTS, NUR_POSTGRES);
  assert.equal(code, 0, ausgabe);
  assert.deepEqual({ bestanden, uebersprungen }, { bestanden: 2, uebersprungen: 0 }, ausgabe);
});

mitPostgres("Verstellt ein Test die Uhr, zeigt Postgres überall genau diese Zeit und danach wieder die echte", async (t, adresse) => {
  const prozess = await testprozess(t);
  await prozess.frage("oeffnen");
  const echteZeit = async () => Number((await abfrage(adresse, "SELECT floor(extract(epoch FROM clock_timestamp()) * 1000) AS ms"))[0].ms);
  const vorher = await echteZeit();
  const { gestellt, vorgestellt, zurueckgestellt } = await prozess.frage("verstellteUhr", { ms: GESTELLT_MS, spaeterMs: SPAETER_MS });
  const nachher = await echteZeit();
  assert.deepEqual(gestellt, alleZeiten(GESTELLT_MS));
  assert.deepEqual(vorgestellt, alleZeiten(SPAETER_MS));
  for (const [stelle, ms] of Object.entries(zurueckgestellt)) assert.ok(ms >= vorher && ms <= nachher, `${stelle}: ${ms} liegt nicht zwischen ${vorher} und ${nachher}`);
  await prozess.beenden();
});

mitPostgres("Geht die Uhr in einer Transaktion vor, bleibt now() auf deren Beginn und clock_timestamp() geht mit", async (t) => {
  const prozess = await testprozess(t);
  await prozess.frage("oeffnen");
  const { innen, ausloeser, abgebrochen, danach } = await prozess.frage("uhrInTransaktion", { ms: GESTELLT_MS, spaeterMs: SPAETER_MS });
  assert.deepEqual(innen, { ...alleZeiten(GESTELLT_MS), uhr: SPAETER_MS });
  assert.match(ausloeser, /division by zero/);
  assert.match(abgebrochen, /current transaction is aborted/);
  assert.deepEqual(danach, alleZeiten(SPAETER_MS));
  await prozess.beenden();
});

mitPostgres("Zwei Testprozesse legen gleichzeitig dieselbe Rolle an und benutzen sie, auch wenn es sie schon gibt", async (t, adresse) => {
  const prozesse = await Promise.all([testprozess(t), testprozess(t)]);
  const { rolle, oeffnen } = proberolle(t, adresse, "gleichzeitig");
  for (const vorhanden of [[], [{ rolname: rolle }]]) {
    await Promise.all(prozesse.map(oeffnen));
    assert.deepEqual(await vorhandeneRollen(adresse, rolle), vorhanden);
    const ergebnisse = await Promise.all(prozesse.map((prozess) => prozess.frage("ausfuehren", { text: rolleBenutzen(rolle) })));
    for (const ergebnis of ergebnisse) assert.deepEqual(ergebnis, [[], [], [], [], [], [{ rolle, wert: "DROP ROLE; bleibt Text" }]]);
  }
  await Promise.all(prozesse.map((prozess) => prozess.beenden()));
});

mitPostgres("Löscht ein Test eine Rolle, die eine andere Testdatenbank noch benutzt, scheitert keiner von beiden", async (t, adresse) => {
  const prozesse = await Promise.all([testprozess(t), testprozess(t)]);
  const { rolle, oeffnen } = proberolle(t, adresse, "geloescht");
  await Promise.all(prozesse.map(oeffnen));
  const [loeschend, benutzend] = prozesse;
  for (const prozess of prozesse) await prozess.frage("ausfuehren", { text: rolleBenutzen(rolle) });
  const geloescht = await loeschend.frage("ausfuehren", { text: `RESET ROLE; DROP OWNED BY ${rolle}; DROP ROLE ${rolle}; SELECT 'weiter' AS danach` });
  assert.deepEqual(geloescht, [[], [], [], [{ danach: "weiter" }]]);
  const weiter = await benutzend.frage("ausfuehren", { text: `RESET ROLE; SET ROLE ${rolle}; SELECT count(*)::int AS zeilen FROM eigentum` });
  assert.deepEqual(weiter.at(-1), [{ zeilen: 1 }]);
  await Promise.all(prozesse.map((prozess) => prozess.beenden()));
});

mitPostgres("Ein anderer Prozess erreicht über die gelieferte Adresse dieselbe Testdatenbank mit der gesetzten Rolle, nicht als Superuser am Zeilenschutz vorbei", async (t, adresse) => {
  const prozess = await testprozess(t);
  const { rolle, oeffnen } = proberolle(t, adresse, "adresse");
  const datenbank = await oeffnen(prozess);
  const werBinIch = async () => abfrage(await prozess.frage("adresseFuerAndereProzesse"), "SELECT current_database() AS datenbank, current_user::text AS rolle");
  const [{ rolle: angemeldet }] = await abfrage(adresse, "SELECT current_user::text AS rolle");
  assert.deepEqual(await werBinIch(), [{ datenbank, rolle: angemeldet }], "ohne gesetzte Rolle gilt die Anmeldung");
  await prozess.frage("ausfuehren", { text: rolleBenutzen(rolle) });
  assert.deepEqual(await werBinIch(), [{ datenbank, rolle }], "mit SET ROLE gilt die Rolle der Testsitzung");
  await prozess.beenden();
});

const LESEROLLE = "kennzahlen_leser";
const GRENZE_SQL = `SELECT rolconnlimit AS grenze FROM pg_roles WHERE rolname = '${LESEROLLE}'`;

async function eigeneRollen(adresse, { nummer }) {
  const zeilen = await abfrage(adresse, "SELECT rolname FROM pg_roles WHERE starts_with(rolname, $1)", [`hermes_test_${nummer}_`]);
  return zeilen.map(({ rolname }) => rolname);
}

for (const anlegen of [`CREATE ROLE ${LESEROLLE}`, `create role "${LESEROLLE}"`, `CREATE ROLE ${LESEROLLE.toUpperCase()}`]) {
  mitPostgres(`${anlegen}: Zwei gleichzeitige Testprozesse haben je ihre eigene Leserolle, und keiner verstellt die des anderen`, async (t, adresse) => {
    const prozesse = await Promise.all([testprozess(t), testprozess(t)]);
    const [aendernd, unberuehrt] = prozesse;
    await Promise.all(prozesse.map((prozess) => prozess.frage("oeffnen")));
    await Promise.all(prozesse.map((prozess) => prozess.frage("ausfuehren", { text: `${anlegen} NOLOGIN CONNECTION LIMIT 2` })));
    await aendernd.frage("ausfuehren", { text: `ALTER ROLE ${LESEROLLE} CONNECTION LIMIT -1` });
    assert.deepEqual(await aendernd.frage("abfragen", { text: GRENZE_SQL }), [{ grenze: -1 }]);
    assert.deepEqual(await unberuehrt.frage("abfragen", { text: GRENZE_SQL }), [{ grenze: 2 }], "die Grenze im anderen Prozess bleibt");
    assert.deepEqual(await vorhandeneRollen(adresse, LESEROLLE), [], "auf dem Server darf keine geteilte Leserolle entstehen");
    await Promise.all(prozesse.map((prozess) => prozess.beenden()));
  });
}

mitPostgres("Ein Test liest die Leserolle überall unter ihrem Namen aus der Produktion, die Testdatenbank unter ihrem echten", async (t, adresse) => {
  const prozess = await testprozess(t);
  const datenbank = await prozess.frage("oeffnen");
  await prozess.frage("ausfuehren", {
    text: `CREATE ROLE ${LESEROLLE} NOLOGIN;
      CREATE TABLE probe (wert int);
      CREATE POLICY nur_leser ON probe TO ${LESEROLLE} USING (current_user = '${LESEROLLE}');
      SET ROLE ${LESEROLLE}`,
  });
  const lesen = async (text, werte) => (await prozess.frage("abfragen", { text, werte }))[0];
  assert.deepEqual(await lesen("SELECT current_user::text AS rolle, current_database() AS datenbank"), { rolle: LESEROLLE, datenbank });
  assert.deepEqual(await lesen("SELECT rolname FROM pg_roles WHERE rolname = $1", [LESEROLLE]), { rolname: LESEROLLE });
  assert.deepEqual(await lesen("SELECT count(*)::int AS anzahl FROM pg_roles WHERE rolname = ANY($1)", [[LESEROLLE]]), { anzahl: 1 });
  const { roles, qual } = await lesen("SELECT roles::text[] AS roles, qual FROM pg_policies WHERE policyname = 'nur_leser'");
  assert.deepEqual(roles, [LESEROLLE]);
  assert.match(qual, /'kennzahlen_leser'/);
  assert.deepEqual(await vorhandene(adresse, [datenbank]), new Set([datenbank]), "current_database() nennt die Datenbank, die es auf dem Server gibt");
  await prozess.beenden();
});

mitPostgres("Über die gelieferte Adresse arbeitet auch ein anderer Prozess unter der Leserolle dieser Testdatenbank", async (t) => {
  const prozess = await testprozess(t);
  await prozess.frage("oeffnen");
  await prozess.frage("ausfuehren", { text: `CREATE ROLE ${LESEROLLE} NOLOGIN; CREATE TABLE probe (wert int); GRANT INSERT ON probe TO ${LESEROLLE}; SET ROLE ${LESEROLLE}` });
  const [{ einfuegen, lesen }] = await abfrage(
    await prozess.frage("adresseFuerAndereProzesse"),
    "SELECT has_table_privilege('probe', 'INSERT') AS einfuegen, has_table_privilege('probe', 'SELECT') AS lesen",
  );
  assert.deepEqual({ einfuegen, lesen }, { einfuegen: true, lesen: false });
  await prozess.beenden();
});

mitPostgres("Schließt die Testdatenbank, ist ihre Leserolle samt Rechten vom Server weg", async (t, adresse) => {
  const prozess = await testprozess(t);
  await prozess.frage("oeffnen");
  await prozess.frage("ausfuehren", { text: `CREATE ROLE ${LESEROLLE} NOLOGIN; CREATE TABLE probe (wert int); GRANT SELECT ON probe TO ${LESEROLLE}` });
  assert.equal((await eigeneRollen(adresse, prozess)).length, 1, "solange die Testdatenbank offen ist, gibt es ihre Leserolle");
  await prozess.frage("schliessen");
  assert.deepEqual(await eigeneRollen(adresse, prozess), []);
  await prozess.beenden();
});

for (const [zustand, zusatz] of Object.entries({ "": "", " mitten im Umbenennen": `; ALTER ROLE ${LESEROLLE} RENAME TO ${LESEROLLE}_weg` })) {
  mitPostgres(`Wird ein Testprozess${zustand} abgeschossen, räumt der nächste Lauf seine Leserolle weg`, async (t, adresse) => {
    const prozess = await testprozess(t);
    const datenbank = await prozess.frage("oeffnen");
    await prozess.frage("ausfuehren", { text: `CREATE ROLE ${LESEROLLE} NOLOGIN; CREATE TABLE probe (wert int); GRANT SELECT ON probe TO ${LESEROLLE}${zusatz}` });
    assert.equal((await eigeneRollen(adresse, prozess)).length, 1);
    await prozess.abschiessen();
    await bisNiemandVerbundenIst(t, adresse, datenbank);
    await (await testprozess(t)).beenden();
    assert.deepEqual(await eigeneRollen(adresse, prozess), []);
  });
}

mitPostgres("Befehle, die auf dem Server andere Läufe träfen, lehnt die Testhilfe ab und ändert dort nichts", async (t, adresse) => {
  const rechteAnPostgres = () => abfrage(adresse, "SELECT datacl::text FROM pg_database WHERE datname = 'postgres'");
  const vorher = await rechteAnPostgres();
  const prozess = await testprozess(t);
  await prozess.frage("oeffnen");
  const befehle = [
    "ALTER ROLE postgres CONNECTION LIMIT -1",
    "DO $$ BEGIN ALTER ROLE postgres CONNECTION LIMIT -1; END $$",
    "GRANT CONNECT ON DATABASE postgres TO PUBLIC",
    'GRANT CONNECT ON DATABASE "postgres" TO PUBLIC',
  ];
  for (const befehl of befehle) {
    for (const meldung of await prozess.frage("abgelehnt", { befehl })) assert.match(meldung ?? `ausgeführt: ${befehl}`, /ganzen Server.*ALTER ROLE.*fremden Datenbanken.*#8633/s, befehl);
  }
  assert.deepEqual(await rechteAnPostgres(), vorher);
  const eigene = await prozess.frage("oeffnen");
  assert.deepEqual(await prozess.frage("ausfuehren", { text: `GRANT CREATE ON DATABASE "${eigene}" TO PUBLIC` }), [[]], "Rechte an der eigenen Testdatenbank bleiben erlaubt");
  await prozess.beenden();
});

for (const weg of KOPIERWEGE) {
  mitPostgres(`${weg}: Die Kopie trennt die Stände ab diesem Moment, wartende Abfragen gelingen und die Sitzung bleibt, wie sie war`, async (t, adresse) => {
    const prozess = await testprozess(t);
    const { rolle, oeffnen } = proberolle(t, adresse, weg.toLowerCase());
    await oeffnen(prozess);
    const { original, kopie, sitzung } = await prozess.frage("kopieren", { rolle, weg });
    assert.deepEqual({ original, kopie }, { original: 2, kopie: 3 });
    assert.deepEqual(sitzung, { rolle, mandant: "mandant-a", abfragefrist: "61s", sperrfrist: "7s" });
    await prozess.beenden();
  });

  mitPostgres(`${weg}: Mit offener Transaktion oder gehaltener Sperre scheitert die Kopie mit dem Grund, und beides besteht weiter`, async (t) => {
    const prozess = await testprozess(t);
    await prozess.frage("oeffnen");
    const { transaktion, geschrieben, sperre, nochGehalten } = await prozess.frage("kopierenVerweigert", { weg });
    assert.match(transaktion ?? "kopiert", new RegExp(`^${weg} .*Transaktion`));
    assert.match(sperre ?? "kopiert", new RegExp(`^${weg} .*Advisory-Sperre`));
    assert.deepEqual({ geschrieben, nochGehalten }, { geschrieben: 1, nochGehalten: true });
    await prozess.beenden();
  });
}

mitPostgres("Das Abbild eines beendeten Kindes lässt sich mehrmals öffnen, auch wenn dazwischen ein fremder Testprozess Reste löscht", async (t) => {
  const eltern = await testprozess(t);
  const kind = await testprozess(t, { ...NUR_POSTGRES, [PROZESS]: String(eltern.nummer) });
  await kind.frage("oeffnen");
  await kind.frage("ausfuehren", { text: "CREATE TABLE probe (wert text); INSERT INTO probe VALUES ('vor dem Neustart')" });
  const inhalt = await kind.frage("abbild");
  await kind.frage("ausfuehren", { text: "INSERT INTO probe VALUES ('nach dem Abbild')" });
  await kind.beenden();
  await (await testprozess(t)).beenden();
  for (const mal of ["erstes", "zweites"]) {
    await eltern.frage("abbildOeffnen", { inhalt });
    assert.deepEqual(await eltern.frage("abfragen", { text: "SELECT wert FROM probe" }), [{ wert: "vor dem Neustart" }], `${mal} Öffnen`);
    await eltern.frage("ausfuehren", { text: "INSERT INTO probe VALUES ('nur in dieser Kopie')" });
  }
  await eltern.beenden();
});

mitPostgres("Das Abbild eines Testprozesses, den es nicht mehr gibt, löscht der nächste Lauf", async (t, adresse) => {
  const prozess = await testprozess(t);
  const eigene = await prozess.frage("oeffnen");
  await prozess.frage("abbild");
  const vorher = await datenbankenVon(adresse, prozess);
  assert.ok(vorher.includes(eigene));
  assert.equal(vorher.length, 2, "die offene Datenbank und ihr Abbild");
  await prozess.beenden();
  await (await testprozess(t)).beenden();
  assert.deepEqual(await datenbankenVon(adresse, prozess), []);
});

mitPostgres("Ein Abbild von PGlite lehnt die Testhilfe auf Postgres ab und sagt, warum", async (t) => {
  const [postgres, pglite] = await Promise.all([testprozess(t), testprozess(t, { [SCHALTER]: undefined })]);
  await pglite.frage("oeffnen");
  const inhalt = await pglite.frage("abbild");
  await assert.rejects(postgres.frage("abbildOeffnen", { inhalt }), /Abbild stammt nicht von der Testhilfe für Postgres/);
  await Promise.all([postgres.beenden(), pglite.beenden()]);
});

mitPostgres("Nach leseSpeicher() bleibt von der Kopie weder Verbindung noch Datenbank, nur die von Hermes", async (t) => {
  const prozess = await testprozess(t);
  const { datenbank, vorhanden } = await prozess.frage("speicherDesKindesLesen");
  assert.deepEqual(vorhanden, [{ datenbank, verbindungen: 1 }]);
  await prozess.beenden();
});

for (const datei of TESTS_MIT_KOPIEN) {
  mitPostgres(`Mit Kopien und Neustart von Hermes ist ${basename(datei)} auch auf Postgres grün`, async () => {
    const { code, ausgabe, bestanden, uebersprungen } = await testdateiLaufenLassen(datei, NUR_POSTGRES);
    assert.equal(code, 0, ausgabe);
    assert.ok(bestanden > 0, ausgabe);
    assert.equal(uebersprungen, 0, ausgabe);
  });
}

async function naechsterLauf(t, zusatz) {
  const prozess = await testprozess(t, zusatz);
  await prozess.frage("echteDatenbank");
  await prozess.beenden();
}

async function aufDemServer(adresse, angelegt) {
  const datenbanken = await vorhandene(adresse, angelegt.map(({ datenbank }) => datenbank));
  const zeilen = await abfrage(adresse, "SELECT rolname FROM pg_roles WHERE rolname = ANY($1)", [angelegt.flatMap(({ rolle }) => rolle ?? [])]);
  const rollen = new Set(zeilen.map(({ rolname }) => rolname));
  return angelegt.map(({ datenbank, rolle }) => ({ datenbank: datenbanken.has(datenbank), ...(rolle ? { rolle: rollen.has(rolle) } : {}) }));
}

function vomServerLoeschen(t, adresse, angelegt) {
  t.after(() =>
    mitVerbindung(adresse, async (verbindung) => {
      for (const { datenbank } of angelegt) await verbindung.query(`DROP DATABASE IF EXISTS "${datenbank}" WITH (FORCE)`);
      for (const { rolle } of angelegt) if (rolle) await verbindung.query(`DROP ROLE IF EXISTS "${rolle}"`);
    }),
  );
}

for (const [lauf, zusatz] of Object.entries(LAEUFE)) {
  mitPostgres(`${lauf}: Datenbank und Rolle aus echtes-postgres.js und test-rolle.js sind nach einem Abschuss beim nächsten Lauf weg, benutzte bleiben`, async (t, adresse) => {
    const angelegt = [];
    vomServerLoeschen(t, adresse, angelegt);
    const [ohneRolle, mitRolle, totAberBenutzt, lebend] = await Promise.all(Array.from({ length: 4 }, () => testprozess(t, zusatz)));
    angelegt.push(await ohneRolle.frage("echteDatenbank"));
    for (const prozess of [mitRolle, totAberBenutzt, lebend]) angelegt.push(await prozess.frage("echteDatenbankMitRolle"));
    const weg = { datenbank: false, rolle: false };
    const da = { datenbank: true, rolle: true };
    assert.deepEqual(await aufDemServer(adresse, angelegt), [{ datenbank: true }, da, da, da]);

    const [erste, , benutzt] = angelegt;
    await mitVerbindung(adresseFuer(adresse, benutzt.datenbank), async () => {
      await Promise.all([ohneRolle, mitRolle, totAberBenutzt].map((prozess) => prozess.abschiessen()));
      await bisNiemandVerbundenIst(t, adresse, erste.datenbank);
      await naechsterLauf(t, zusatz);
      assert.deepEqual(await aufDemServer(adresse, angelegt), [{ datenbank: false }, weg, da, da]);
    });
    await bisNiemandVerbundenIst(t, adresse, benutzt.datenbank);
    await naechsterLauf(t, zusatz);
    assert.deepEqual(await aufDemServer(adresse, angelegt), [{ datenbank: false }, weg, weg, da]);
    await lebend.beenden();
    assert.deepEqual(await aufDemServer(adresse, angelegt), [{ datenbank: false }, weg, weg, weg]);
  });
}

mitPostgres("Datenbank und Rolle mit altem Namen ohne Prozessnummer bleiben liegen, weil sie zu einem laufenden älteren Zweig gehören können", async (t, adresse) => {
  const name = `hermes_test_${randomBytes(ALTER_NAME_BYTES).toString("hex")}`;
  const alt = [{ datenbank: name, rolle: name }];
  vomServerLoeschen(t, adresse, alt);
  await mitVerbindung(adresse, async (verbindung) => {
    await verbindung.query(`CREATE ROLE "${name}" NOLOGIN`);
    await verbindung.query(`CREATE DATABASE "${name}"`);
  });
  for (const zusatz of Object.values(LAEUFE)) await naechsterLauf(t, zusatz);
  assert.deepEqual(await aufDemServer(adresse, alt), [{ datenbank: true, rolle: true }]);
});

mitPostgres("Eine sieben Tage nicht benutzte Vorlage ist nach dem nächsten Vorlagenbau weg, eine heute benutzte bleibt", async (t, adresse) => {
  const angelegt = [];
  t.after(() => vorlagenLoeschen(adresse, angelegt));
  const prozess = await testprozess(t);
  const benutzen = async (zweck) => {
    const { vorlage } = await prozess.frage("ausVorlage", { name: `probe-alter-${zweck}-${process.pid}`, tabelle: "probe", teile: [] });
    if (!angelegt.includes(vorlage)) angelegt.push(vorlage);
    return vorlage;
  };
  const tag = async (vorTagen) => (await abfrage(adresse, "SELECT to_char(current_date - $1::int, 'YYYY-MM-DD') AS tag", [vorTagen]))[0].tag;
  const vermerk = async (name) => (await abfrage(adresse, "SELECT shobj_description(oid, 'pg_database') AS vermerk FROM pg_database WHERE datname = $1", [name]))[0].vermerk;
  const zuletztBenutzt = async (name, vorTagen) => {
    const datum = await tag(vorTagen);
    await mitVerbindung(adresse, (verbindung) => verbindung.query(`COMMENT ON DATABASE "${name}" IS '${datum}'`));
  };
  const abgelaufen = await benutzen("abgelaufen");
  const fastAbgelaufen = await benutzen("fast-abgelaufen");
  const wiederBenutzt = await benutzen("wieder-benutzt");
  const ohneVermerk = await benutzen("ohne-vermerk");
  assert.equal(await vermerk(abgelaufen), await tag(0), "eine neue Vorlage trägt den heutigen Tag");

  await zuletztBenutzt(abgelaufen, 7);
  await zuletztBenutzt(fastAbgelaufen, 5);
  await zuletztBenutzt(wiederBenutzt, 7);
  await mitVerbindung(adresse, (verbindung) => verbindung.query(`COMMENT ON DATABASE "${ohneVermerk}" IS NULL`));
  await benutzen("wieder-benutzt");
  assert.equal(await vermerk(wiederBenutzt), await tag(0), "die Benutzung erneuert den Tag");

  const neu = await benutzen("neu");
  assert.deepEqual(await vorhandene(adresse, angelegt), new Set([fastAbgelaufen, wiederBenutzt, ohneVermerk, neu]));
  assert.equal(await vermerk(ohneVermerk), await tag(0), "eine Vorlage aus der Zeit vor dem Vermerk bekommt ab jetzt ihre sieben Tage");
  await prozess.beenden();
});

test("Ohne HERMES_TEST_POSTGRES_URL überspringen Tests mit echteDatenbank, statt zu scheitern", { timeout: ZEITGRENZE_MS }, async () => {
  const { code, ausgabe, uebersprungen } = await testdateiLaufenLassen(ECHTES_POSTGRES_TESTS, { [POSTGRES_VARIABLE]: undefined });
  assert.equal(code, 0, ausgabe);
  assert.equal(uebersprungen, 3, ausgabe);
  assert.match(ausgabe, /kein Postgres, übersprungen \(HERMES_TEST_POSTGRES_URL fehlt\)/);
});

mitPostgres("Was auf Postgres nicht geht, sagt die Testhilfe mit dem Namen der Funktion", async (t) => {
  const prozess = await testprozess(t);
  await prozess.frage("oeffnen");
  assert.match(await prozess.frage("ohnePostgres"), /^pgliteSocketServer .*HERMES_TESTDATENBANK=postgres/);
  await prozess.beenden();
});

test("Ohne HERMES_TEST_POSTGRES_URL scheitert der Lauf und sagt, was zu tun ist", { timeout: ZEITGRENZE_MS }, async () => {
  const { code, ausgabe, uebersprungen } = await testdateiLaufenLassen(PGLITE_TESTS, { ...NUR_POSTGRES, [POSTGRES_VARIABLE]: undefined });
  assert.notEqual(code, 0, ausgabe);
  assert.match(ausgabe, /HERMES_TESTDATENBANK=postgres braucht HERMES_TEST_POSTGRES_URL\. Starte Postgres und setze .*README\.md, Abschnitt 3d/);
  assert.equal(uebersprungen, 0, ausgabe);
});

test("Ein unbekannter Wert in HERMES_TESTDATENBANK lässt den Lauf scheitern, statt still PGlite zu nehmen", { timeout: ZEITGRENZE_MS }, async () => {
  const { code, ausgabe } = await testdateiLaufenLassen(PGLITE_TESTS, { [SCHALTER]: "postgers" });
  assert.notEqual(code, 0, ausgabe);
  assert.match(ausgabe, /HERMES_TESTDATENBANK=postgers gibt es nicht\. Erlaubt ist HERMES_TESTDATENBANK=postgres/);
});

test("Ein leeres HERMES_TESTDATENBANK gilt wie nicht gesetzt: PGlite, ohne Adresse", { timeout: ZEITGRENZE_MS }, async (t) => {
  const prozess = await testprozess(t, { [SCHALTER]: "", [POSTGRES_VARIABLE]: undefined });
  await prozess.frage("oeffnen");
  assert.deepEqual(await prozess.frage("abfragen", { text: "SELECT 1 AS eins" }), [{ eins: 1 }]);
  await prozess.beenden();
});
