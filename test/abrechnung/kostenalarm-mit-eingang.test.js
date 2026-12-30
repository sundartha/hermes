import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesImTestprozess, LOGIN_SUB } from "./server-mit-testdatenbank.js";

const ZEITGRENZE_MS = 120_000;
const WILLKOMMENSMAIL = new Set(["Willkommen bei Hermes", "Welcome to Hermes"]);

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "", eingang: true });

test("KV2-1 (e) Verhalten: mit Alarm-Eingang, ohne SMS und Mail, warnt der Serverstart nicht mit 'kosten_alarm_ohne_ziel'", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = laufendesHermes();
  await hermes.anmelden();
  const logins = await hermes.warteAufProtokoll("login", (zeile) => zeile.actor_sub === LOGIN_SUB, t);
  assert.equal(logins.length, 1, "der Start ist durchgelaufen: die Anmeldung steht im Prüfprotokoll");
  const warnungen = await hermes.db.query("SELECT id FROM audit_log WHERE action = $1", ["kosten_alarm_ohne_ziel"]);
  assert.equal(warnungen.rows.length, 0, "mit Eingang sieht jemand die Kosten-Befunde, keine Warnung");
  const andereMails = hermes.testPostfach.filter(({ subject }) => !WILLKOMMENSMAIL.has(subject));
  assert.deepEqual(andereMails, [], "ohne Alarmziel geht außer der Willkommensmail zur Anmeldung keine Mail hinaus");
});
