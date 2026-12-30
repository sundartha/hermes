import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesImTestprozess, LOGIN_SUB } from "./server-mit-testdatenbank.js";

const HTTP_FOUND = 302;
const ALARM_POSTFACH = "postfach@kv2.invalid";
const ZEITGRENZE_MS = 120_000;

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: ALARM_POSTFACH, eingang: true });

test("KV2-1 (e) Verhalten: Web-Anmeldung über den Rückruf gibt eine Sitzung und schreibt 'login' ins Prüfprotokoll", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = laufendesHermes();
  const { rueckruf, sessionCookie } = await hermes.anmelden();
  assert.equal(rueckruf.status, HTTP_FOUND, "der Rückruf leitet nach erfolgreicher Anmeldung weiter");
  assert.ok(sessionCookie, "der Rückruf setzt das Sitzungs-Cookie");

  const logins = await hermes.warteAufProtokoll("login", (zeile) => zeile.actor_sub === LOGIN_SUB, t);
  assert.equal(logins.length, 1, "genau ein 'login'-Eintrag für den angemeldeten Betreiber");
});
