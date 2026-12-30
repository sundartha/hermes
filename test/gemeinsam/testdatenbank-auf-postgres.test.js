import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { basename } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { skriptLauf } from "./skript-lauf.js";
import { adresseOderUeberspringen, hauptversionLautSquawk, mitVerbindung, POSTGRES_VARIABLE } from "./postgres-datenbank.js";
import { nameMitProzess } from "./testdatenbank-namen.js";

const PROZESS = "HERMES_TESTDATENBANK_PROZESS";
const KIND = fileURLToPath(new URL("./testdatenbank-auf-postgres-kind.js", import.meta.url));
const TESTDATENBANK_TESTS = fileURLToPath(new URL("./testdatenbank.test.js", import.meta.url));
const ECHTES_POSTGRES_TESTS = fileURLToPath(new URL("./postgres-echt.test.js", import.meta.url));
const ZEITGRENZE_MS = 120_000;
const LESEROLLE = "kennzahlen_leser";
const GRENZE_SQL = `SELECT rolconnlimit AS grenze FROM pg_roles WHERE rolname = '${LESEROLLE}'`;

function umgebungMit(zusatz) {
  const ungeerbt = { NODE_TEST_CONTEXT: undefined, [PROZESS]: undefined };
  const umgebung = { ...process.env, NODE_ENV: "test", ...ungeerbt, ...zusatz };
  return Object.fromEntries(Object.entries(umgebung).filter(([, wert]) => wert !== undefined));
}

async function testprozess(t) {
  const abbruch = new AbortController();
  const kind = spawn(process.execPath, [KIND], {
    env: umgebungMit({}),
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
  t.after(() => {
    abbruch.abort();
    return ende;
  });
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
    async beenden() {
      await frage("beenden");
      assert.deepEqual(await ende, { code: 0, signal: null }, fehlerausgabe);
    },
  };
}

async function testdateiLaufenLassen(datei, zusatz) {
  const { status: code, ausgabe } = await skriptLauf(`Testlauf ${basename(datei)}`, [process.execPath, "--test", "--test-reporter=tap", datei], { env: umgebungMit(zusatz) });
  return { code, ausgabe, uebersprungen: Number(/^# skipped (\d+)$/m.exec(ausgabe)?.[1]) };
}

const abfrage = (adresse, text, werte) => mitVerbindung(adresse, async (verbindung) => (await verbindung.query(text, werte)).rows);

const vorhandeneRollen = (adresse, rolle) => abfrage(adresse, "SELECT rolname FROM pg_roles WHERE rolname = $1", [rolle]);

async function eigeneRollen(adresse, { nummer }) {
  const zeilen = await abfrage(adresse, "SELECT rolname FROM pg_roles WHERE starts_with(rolname, $1)", [`hermes_test_p${nummer}_`]);
  return zeilen.map(({ rolname }) => rolname);
}

const mitPostgres = (name, arbeit) =>
  test(name, { timeout: ZEITGRENZE_MS }, async (t) => {
    const adresse = adresseOderUeberspringen(t);
    if (adresse) await arbeit(t, adresse);
  });

mitPostgres("Zwei gleichzeitige Testprozesse haben je ihre eigene Leserolle, und keiner verstellt die des anderen", async (t, adresse) => {
  const prozesse = await Promise.all([testprozess(t), testprozess(t)]);
  const [aendernd, unberuehrt] = prozesse;
  await Promise.all(prozesse.map((prozess) => prozess.frage("oeffnen")));
  await Promise.all(prozesse.map((prozess) => prozess.frage("ausfuehren", { text: `CREATE ROLE ${LESEROLLE} NOLOGIN CONNECTION LIMIT 2` })));
  await aendernd.frage("ausfuehren", { text: `ALTER ROLE ${LESEROLLE} CONNECTION LIMIT -1` });
  assert.deepEqual(await aendernd.frage("abfragen", { text: GRENZE_SQL }), [{ grenze: -1 }]);
  assert.deepEqual(await unberuehrt.frage("abfragen", { text: GRENZE_SQL }), [{ grenze: 2 }], "die Grenze im anderen Prozess bleibt");
  assert.deepEqual(await vorhandeneRollen(adresse, LESEROLLE), [], "auf dem Server darf keine geteilte Leserolle entstehen");
  await Promise.all(prozesse.map((prozess) => prozess.beenden()));
});

mitPostgres("Eine Einstellung der angemeldeten Rolle für die eigene Testdatenbank gilt dort und in keiner anderen Datenbank", async (t, adresse) => {
  const prozess = await testprozess(t);
  await prozess.frage("oeffnen");
  const [{ datenbank }] = await prozess.frage("abfragen", { text: "SELECT current_database() AS datenbank" });

  await prozess.frage("ausfuehren", { text: `ALTER ROLE CURRENT_USER IN DATABASE ${datenbank} SET statement_timeout = '17s'` });

  const eingestellt = await abfrage(adresse, "SELECT datname FROM pg_db_role_setting JOIN pg_database d ON d.oid = setdatabase WHERE setconfig = '{statement_timeout=17s}'");
  assert.deepEqual(eingestellt, [{ datname: datenbank }]);
  await prozess.beenden();
});

for (const [umfang, befehl] of [
  ["eine fremde Datenbank", "ALTER ROLE CURRENT_USER IN DATABASE postgres SET application_name = 'hermes_probe'"],
  ["alle Datenbanken", "ALTER ROLE CURRENT_USER SET application_name = 'hermes_probe'"],
]) {
  mitPostgres(`Eine Einstellung der angemeldeten Rolle für ${umfang} lehnt die Testhilfe ab, denn sie träfe andere Testläufe`, async (t, adresse) => {
    const prozess = await testprozess(t);
    await prozess.frage("oeffnen");

    await assert.rejects(prozess.frage("ausfuehren", { text: befehl }), { message: /träfe andere Testläufe/ });

    assert.deepEqual(await abfrage(adresse, "SELECT setconfig FROM pg_db_role_setting WHERE setconfig = '{application_name=hermes_probe}'"), []);
    await prozess.beenden();
  });
}

mitPostgres("Schließt die Testdatenbank, ist ihre Leserolle samt Rechten vom Server weg", async (t, adresse) => {
  const prozess = await testprozess(t);
  await prozess.frage("oeffnen");
  await prozess.frage("ausfuehren", { text: `CREATE ROLE ${LESEROLLE} NOLOGIN; CREATE TABLE probe (wert int); GRANT SELECT ON probe TO ${LESEROLLE}` });
  assert.equal((await eigeneRollen(adresse, prozess)).length, 1, "solange die Testdatenbank offen ist, gibt es ihre Leserolle");
  await prozess.frage("schliessen");
  assert.deepEqual(await eigeneRollen(adresse, prozess), []);
  await prozess.beenden();
});

mitPostgres("Legen vier Testprozesse immer wieder dieselbe geteilte Rolle an, scheitert keiner, und die Rolle darf danach Rollen anlegen", async (t, adresse) => {
  const prozesse = await Promise.all([testprozess(t), testprozess(t), testprozess(t), testprozess(t)]);
  const rolle = nameMitProzess("test");
  await abfrage(adresse, `CREATE ROLE ${rolle} NOCREATEROLE`);
  t.after(() => abfrage(adresse, `DROP ROLE ${rolle}`));
  await Promise.all(prozesse.map((prozess) => prozess.frage("oeffnen")));
  await Promise.all(
    prozesse.map(async (prozess) => {
      for (let mal = 0; mal < 50; mal += 1) await prozess.frage("ausfuehren", { text: `CREATE ROLE ${rolle} CREATEROLE` });
    }),
  );
  assert.deepEqual(await abfrage(adresse, "SELECT rolcreaterole AS darf FROM pg_roles WHERE rolname = $1", [rolle]), [{ darf: true }]);
  await Promise.all(prozesse.map((prozess) => prozess.beenden()));
});

test("Eine Testdatenbank läuft auf Postgres in der Hauptversion, die auch die Prüfung der Migrationen annimmt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const prozess = await testprozess(t);
  await prozess.frage("oeffnen");
  const [{ version }] = await prozess.frage("abfragen", { text: "SELECT current_setting('server_version_num')::int / 10000 AS version" });
  assert.equal(version, hauptversionLautSquawk());
  await prozess.beenden();
});

test("Ohne HERMES_TEST_POSTGRES_URL überspringen Tests mit echteDatenbank, statt zu scheitern", { timeout: ZEITGRENZE_MS }, async () => {
  const { code, ausgabe, uebersprungen } = await testdateiLaufenLassen(ECHTES_POSTGRES_TESTS, { [POSTGRES_VARIABLE]: undefined });
  assert.equal(code, 0, ausgabe);
  assert.equal(uebersprungen, 1, ausgabe);
  assert.match(ausgabe, /kein Postgres, übersprungen \(HERMES_TEST_POSTGRES_URL fehlt\)/);
});

test("Ohne HERMES_TEST_POSTGRES_URL scheitert der Lauf und sagt, was zu tun ist", { timeout: ZEITGRENZE_MS }, async () => {
  const { code, ausgabe, uebersprungen } = await testdateiLaufenLassen(TESTDATENBANK_TESTS, { [POSTGRES_VARIABLE]: undefined });
  assert.notEqual(code, 0, ausgabe);
  assert.match(ausgabe, /Tests brauchen HERMES_TEST_POSTGRES_URL\. Starte Postgres und setze HERMES_TEST_POSTGRES_URL auf seine Adresse, siehe README\.md, Abschnitt 3d\./);
  assert.equal(uebersprungen, 0, ausgabe);
});
