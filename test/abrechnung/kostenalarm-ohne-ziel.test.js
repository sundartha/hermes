import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesImTestprozess, LOGIN_SUB } from "./server-mit-testdatenbank.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_FOUND = 302;
const WILLKOMMENSMAIL = new Set(["Willkommen bei Hermes", "Welcome to Hermes"]);

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "" });

test("KV2-1 (e) Verhalten: ohne Alarmziel schreibt der Serverstart 'kosten_alarm_ohne_ziel' ins Prüfprotokoll", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = laufendesHermes();
  const eintraege = await hermes.warteAufProtokoll("kosten_alarm_ohne_ziel", undefined, t);
  assert.equal(eintraege.length, 1, "genau ein Eintrag aus dem Serverstart");
  assert.equal(eintraege[0].detail, "kanaele=keine", "der Eintrag nennt nur die Kanal-Art, kein Ziel");
  const andereMails = hermes.testPostfach.filter(({ subject }) => !WILLKOMMENSMAIL.has(subject));
  assert.deepEqual(andereMails, [], "ohne Alarmziel geht außer einer Willkommensmail zur Anmeldung keine Mail hinaus");
});

test("Meldet sich ein Kunde an, leitet der Rückruf mit einem Sitzungs-Cookie weiter, und im Prüfprotokoll steht genau ein Eintrag 'login' für ihn und sein Konto", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = laufendesHermes();
  const { rueckruf, sessionCookie } = await hermes.anmelden();
  assert.equal(rueckruf.status, HTTP_FOUND);
  assert.ok(sessionCookie, "der Rückruf setzt das Sitzungs-Cookie");

  const logins = await hermes.warteAufProtokoll("login", (zeile) => zeile.actor_sub === LOGIN_SUB, t);
  assert.deepEqual(
    logins.map(({ actor_sub, tenant_id }) => ({ actor_sub, tenant_id })),
    [{ actor_sub: LOGIN_SUB, tenant_id: "t_kv2-betreiber" }],
  );
});
