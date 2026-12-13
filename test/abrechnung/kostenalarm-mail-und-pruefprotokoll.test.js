import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesMitPglite, LOGIN_SUB } from "./server-mit-testdatenbank.js";

const HTTP_OK = 200;
const HTTP_FOUND = 302;
const ALARM_POSTFACH = "postfach@kv2.invalid";
const ZEITGRENZE_MS = 120_000;
const DECKUNG_BEFUND = /^grund=coverage_below_threshold deckung=0% /;

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: ALARM_POSTFACH, eingang: true });

test("KV2-1 (e) Verhalten: Web-Anmeldung über den Rückruf gibt eine Sitzung und schreibt 'login' ins Prüfprotokoll", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = laufendesHermes();
  const { rueckruf, sessionCookie } = await hermes.anmelden();
  assert.equal(rueckruf.status, HTTP_FOUND, "der Rückruf leitet nach erfolgreicher Anmeldung weiter");
  assert.ok(sessionCookie, "der Rückruf setzt das Sitzungs-Cookie");

  const logins = await hermes.warteAufProtokoll("login", (zeile) => zeile.actor_sub === LOGIN_SUB, t);
  assert.equal(logins.length, 1, "genau ein 'login'-Eintrag für den angemeldeten Betreiber");
});

test("KV2-1 (e) Verhalten: der Kostenalarm aus dem Sweep landet als Vorfall am Eingang und als Eintrag im Prüfprotokoll", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = laufendesHermes();
  const { sessionCookie: sitzung } = await hermes.anmelden();
  assert.ok(sitzung, "die eigene Anmeldung des Falls gibt ein Sitzungs-Cookie");
  await hermes.db.query("UPDATE tenant SET status = 'active' WHERE id IN (SELECT tenant_id FROM account WHERE sub = $1)", [LOGIN_SUB]);

  const sweep = await hermes.anfrage("/api/billing/cost-truing/sweep", { method: "POST", headers: { cookie: sitzung } });
  assert.equal(sweep.status, HTTP_OK, "der angemeldete Betreiber darf den Sweep auslösen");

  const befunde = await hermes.warteAufProtokoll("cost_truing_befund", (zeile) => DECKUNG_BEFUND.test(zeile.detail ?? ""), t);
  assert.equal(befunde.length, 1, "der Deckungsbefund steht genau einmal im Prüfprotokoll (audit_log)");

  await hermes.warteBis(t, () => hermes.vorfaelle.some((vorfall) => DECKUNG_BEFUND.test(vorfall.text ?? "")));
  const alarme = hermes.vorfaelle.filter((vorfall) => DECKUNG_BEFUND.test(vorfall.text ?? ""));
  assert.equal(alarme.length, 1, "genau ein Vorfall zum Deckungsbefund");
  assert.equal(alarme[0].text, befunde[0].detail, "Vorfall und Prüfprotokoll tragen denselben Befund");
  assert.deepEqual(hermes.testPostfach.filter((mail) => DECKUNG_BEFUND.test(mail.textContent ?? "")), [], "keine Mail");
});
