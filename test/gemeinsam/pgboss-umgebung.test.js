import assert from "node:assert/strict";
import { test } from "node:test";

import { neueTestdatenbank } from "../testdatenbank.js";
import { bossDatenbank } from "./pgboss-umgebung.js";

test("scheitert pg-boss mitten in einer Transaktion, erfährt es den Fehler, und seine nächste Anweisung läuft wieder", async () => {
  const anschluss = bossDatenbank(await neueTestdatenbank());

  await assert.rejects(anschluss.executeSql("BEGIN; SELECT 1 / 0; COMMIT"), { message: "division by zero" });

  assert.deepEqual((await anschluss.executeSql("SELECT 7 AS zahl")).rows, [{ zahl: 7 }]);
});

test("bricht die Verbindung während einer Anweisung ab, erfährt pg-boss den Abbruch und nicht den Fehler des Zurückrollens danach", async () => {
  const anschluss = bossDatenbank(await neueTestdatenbank());

  await assert.rejects(anschluss.executeSql("SELECT pg_terminate_backend(pg_backend_pid())"), {
    message: "terminating connection due to administrator command",
  });
});

test("schickt pg-boss mehrere Anweisungen auf einmal, bekommt es die Zeilen aller Anweisungen in ihrer Reihenfolge", async () => {
  const anschluss = bossDatenbank(await neueTestdatenbank());

  const { rows } = await anschluss.executeSql("BEGIN; SELECT 1 AS zahl; SELECT 2 AS zahl; COMMIT");

  assert.deepEqual(rows, [{ zahl: 1 }, { zahl: 2 }]);
});

test("stellt pg-boss seine Sitzung ein, gelten alle Einstellungen für die folgenden Anweisungen", async () => {
  const anschluss = bossDatenbank(await neueTestdatenbank());

  await anschluss.setSessionStatements(["SET hermes_test.erste = 'a'", "SET hermes_test.zweite = 'b'"]);

  const { rows } = await anschluss.executeSql(
    "SELECT current_setting('hermes_test.erste') AS erste, current_setting($1) AS zweite",
    ["hermes_test.zweite"],
  );
  assert.deepEqual(rows, [{ erste: "a", zweite: "b" }]);
});
