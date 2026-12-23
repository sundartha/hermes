import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { adresseFuer, adresseOderUeberspringen, hauptversionLautSquawk, mitVerbindung, POSTGRES_VARIABLE } from "./echtes-postgres.js";

const SCHALTER = "HERMES_TESTDATENBANK";
const KIND = fileURLToPath(new URL("./testdatenbank-auf-postgres-kind.js", import.meta.url));
const PGLITE_TESTS = fileURLToPath(new URL("./pglite-helfer.test.js", import.meta.url));
const ZEITGRENZE_MS = 120_000;
const VERSIONSTEILER = 10_000;
const NUR_POSTGRES = { [SCHALTER]: "postgres" };

function umgebungMit(zusatz) {
  const umgebung = { ...process.env, NODE_ENV: "test", ...zusatz };
  delete umgebung.NODE_TEST_CONTEXT;
  delete umgebung.__STRYKER_ACTIVE_MUTANT__;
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
  const zeilen = await abfrage(adresse, "SELECT datname, count(*)::int AS anzahl FROM pg_stat_activity WHERE datname = ANY($1) GROUP BY datname", [namen]);
  return Object.fromEntries(zeilen.map(({ datname, anzahl }) => [datname, anzahl]));
}

async function bisNiemandVerbundenIst(t, adresse, name) {
  while (Object.keys(await verbindungenJeDatenbank(adresse, [name])).length > 0) t.signal.throwIfAborted();
}

async function vorlagenLoeschen(adresse, namen) {
  for (const name of namen) await mitVerbindung(adresse, (verbindung) => verbindung.query(`DROP DATABASE IF EXISTS "${name}"`));
}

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

mitPostgres("Rollenbefehle lehnt die Testhilfe ab, und auf dem Server entsteht keine Rolle", async (t, adresse) => {
  const rolle = `hermes_probe_${process.pid}`;
  const prozess = await testprozess(t);
  await prozess.frage("oeffnen");
  for (const befehl of [`CREATE ROLE ${rolle}`, `create user ${rolle}`, "ALTER ROLE postgres CONNECTION LIMIT -1", `DROP ROLE IF EXISTS ${rolle}`]) {
    for (const meldung of await prozess.frage("abgelehnt", { befehl })) assert.match(meldung ?? `ausgeführt: ${befehl}`, /Rollen gelten auf Postgres für den ganzen Server/);
  }
  assert.deepEqual(await abfrage(adresse, "SELECT rolname FROM pg_roles WHERE rolname = $1", [rolle]), []);
  await prozess.beenden();
});

mitPostgres("Was auf Postgres nicht geht, sagt die Testhilfe mit dem Namen der Funktion", async (t) => {
  const prozess = await testprozess(t);
  await prozess.frage("oeffnen");
  const [clone, dumpDataDir, socketServer] = await prozess.frage("ohnePostgres");
  assert.match(clone, /^clone .*HERMES_TESTDATENBANK=postgres/);
  assert.match(dumpDataDir, /^dumpDataDir .*HERMES_TESTDATENBANK=postgres/);
  assert.match(socketServer, /^pgliteSocketServer .*HERMES_TESTDATENBANK=postgres/);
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
