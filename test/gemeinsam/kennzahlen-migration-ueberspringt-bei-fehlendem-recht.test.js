import { mock, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";

const ROLLE = "kennzahlen_leser";
const SICHT = "kennzahlen.messwerte";
const FEHLENDES_RECHT = "42501";
const SPERRFEHLER = "55P03";
const SPERRFEHLER_TEXT = "canceling statement due to lock timeout";
const HTTP_OK = 200;
const TABELLEN = ["call", "account", "tenant"];

const laufendesHermes = await starteHermesMitPglite({
  alarmPostfach: "",
  zusatzRollen: [ROLLE],
  appRolleDatenbankAnlegen: true,
  appRolleVerwaltetZusatzRollen: true,
  appRolleErstelltRollen: true,
  clientBruecke: true,
});

async function erneutStarten(hermes) {
  const protokoll = [];
  const abbrueche = [];
  mock.method(process.stderr, "write", (zeile) => {
    protokoll.push(String(zeile));
    return true;
  });
  mock.method(console, "error", (...teile) => {
    protokoll.push(teile.join(" "));
  });
  mock.method(process, "exit", (code) => {
    abbrueche.push(code);
  });
  try {
    await hermes.schemaErneutAnwenden();
  } finally {
    mock.restoreAll();
  }
  return { protokoll: protokoll.join("\n"), abbrueche };
}

async function mitSperrfehlerNachDerSicht(arbeit) {
  const Basis = pg.Pool;
  const sperrfristen = [];
  pg.Pool = class SperrfehlerPool extends Basis {
    async connect() {
      const client = await super.connect();
      return {
        ...client,
        query: async (text, parameter) => {
          const ergebnis = await client.query(text, parameter);
          if (!String(text).includes(SICHT)) return ergebnis;
          const { rows } = await client.query("SELECT current_setting('lock_timeout') AS frist");
          sperrfristen.push(rows[0].frist);
          throw Object.assign(new Error(SPERRFEHLER_TEXT), { code: SPERRFEHLER });
        },
      };
    }
  };
  try {
    return { ...(await arbeit()), sperrfristen };
  } finally {
    pg.Pool = Basis;
  }
}

async function alsVerwalter(hermes, sql) {
  await hermes.db.exec(`RESET ROLE; ${sql}; SET ROLE ${hermes.appRolle};`);
}

async function sichtVorhanden(hermes) {
  const { rows } = await hermes.db.query("SELECT to_regclass($1) IS NOT NULL AS da", [SICHT]);
  return rows[0].da;
}

async function sichtEntfernen(hermes) {
  await hermes.db.exec("DROP SCHEMA kennzahlen CASCADE");
  assert.equal(await sichtVorhanden(hermes), false, "Vorbedingung: die Sicht ist weg");
}

async function leserVersucht(hermes, abfrage) {
  return hermes.db.transaction(async (transaktion) => {
    await transaktion.exec(`SET LOCAL ROLE ${ROLLE}`);
    return transaktion.query(abfrage).then(
      (ergebnis) => ({ zeilen: ergebnis.rows.length }),
      (fehler) => ({ code: fehler.code }),
    );
  });
}

test("Hat die Leserolle vorher Leserecht auf Anrufe, Konten und Kunden, nimmt der Start es ihr, und sie liest weiter die Kennzahlen", async () => {
  const hermes = laufendesHermes();
  for (const tabelle of TABELLEN) await hermes.db.exec(`GRANT SELECT ON ${tabelle} TO ${ROLLE}`);
  for (const tabelle of TABELLEN) {
    const vorher = await leserVersucht(hermes, `SELECT 1 FROM ${tabelle} LIMIT 1`);
    assert.equal(vorher.code, undefined, `Vorbedingung: ${tabelle} ist lesbar`);
  }
  const { abbrueche } = await erneutStarten(hermes);
  assert.deepEqual(abbrueche, []);
  for (const tabelle of TABELLEN) {
    assert.deepEqual(await leserVersucht(hermes, `SELECT 1 FROM ${tabelle} LIMIT 1`), { code: FEHLENDES_RECHT }, `${tabelle} ist gesperrt`);
  }
  const sicht = await leserVersucht(hermes, `SELECT 1 FROM ${SICHT} LIMIT 1`);
  assert.equal(sicht.code, undefined, "die Sicht bleibt lesbar");
  assert.ok(sicht.zeilen > 0);
});

test("Scheitert die Kennzahlen-Migration an einer Sperre, bricht der Start ab, nennt die Ursache und hinterlässt keine Sicht; auf die Sperre wartet er höchstens 5 s", async () => {
  const hermes = laufendesHermes();
  await sichtEntfernen(hermes);
  const lauf = await mitSperrfehlerNachDerSicht(() => erneutStarten(hermes));
  assert.deepEqual(lauf.sperrfristen, ["5s"]);
  assert.deepEqual(lauf.abbrueche, [1]);
  assert.ok(lauf.protokoll.includes(SPERRFEHLER_TEXT), lauf.protokoll);
  assert.equal(await sichtVorhanden(hermes), false);
});

test("Fehlt das Recht für eine andere Migration, bricht der Start ab, nennt die Ursache und legt auch die Kennzahlen nicht an", async () => {
  const hermes = laufendesHermes();
  assert.equal(await sichtVorhanden(hermes), false, "Vorbedingung: die Sicht ist weg");
  await hermes.db.exec("DELETE FROM schema_migrations");
  await alsVerwalter(hermes, "ALTER TABLE leitungsplatz OWNER TO CURRENT_USER");
  const lauf = await erneutStarten(hermes);
  await alsVerwalter(hermes, `ALTER TABLE leitungsplatz OWNER TO ${hermes.appRolle}`);
  assert.deepEqual(lauf.abbrueche, [1]);
  assert.match(lauf.protokoll, /must be owner of table leitungsplatz/);
  assert.equal(await sichtVorhanden(hermes), false);
});

test("Fehlt der Datenbankrolle das Recht für die Kennzahlen, startet Hermes ohne die Sicht und nennt den Grund ohne Zugangsdaten", async () => {
  const hermes = laufendesHermes();
  const { rows } = await hermes.db.query("SELECT current_database() AS name");
  await alsVerwalter(hermes, `REVOKE CREATE ON DATABASE ${rows[0].name} FROM ${hermes.appRolle}`);
  assert.equal(await sichtVorhanden(hermes), false, "Vorbedingung: die Sicht ist weg");
  const { abbrueche, protokoll } = await erneutStarten(hermes);
  assert.deepEqual(abbrueche, []);
  assert.match(protokoll, /permission denied for database/);
  assert.ok(!protokoll.includes("postgres://"), protokoll);
  assert.equal(await sichtVorhanden(hermes), false);
  assert.equal((await hermes.anfrage("/healthz")).status, HTTP_OK);
});
