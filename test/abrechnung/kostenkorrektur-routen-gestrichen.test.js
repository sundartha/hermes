import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesMitPglite, LOGIN_SUB } from "./server-mit-testdatenbank.js";

const HTTP_OK = 200;
const HTTP_NICHT_GEFUNDEN = 404;
const ZEITGRENZE_MS = 120_000;

const GESTRICHENE_ROUTEN = [
  { methode: "POST", pfad: "/api/billing/cost-truing/sweep" },
  { methode: "GET", pfad: "/api/billing/cost-drift" },
  { methode: "GET", pfad: "/api/billing/kosten-deckung" },
];

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "" });

test("Kostenkorrektur gestrichen: der angemeldete Betreiber bekommt auf den drei Routen der Kostenkorrektur 404, die Plattformkosten bleiben erreichbar", { timeout: ZEITGRENZE_MS }, async () => {
  const hermes = laufendesHermes();
  const { sessionCookie: sitzung } = await hermes.anmelden();
  assert.ok(sitzung, "die Anmeldung des Betreibers gibt ein Sitzungs-Cookie");
  await hermes.db.query("UPDATE tenant SET status = 'active' WHERE id IN (SELECT tenant_id FROM account WHERE sub = $1)", [LOGIN_SUB]);

  const plattformkosten = await hermes.anfrage("/api/billing/platform-costs", { headers: { cookie: sitzung } });
  assert.equal(plattformkosten.status, HTTP_OK, "der Betreiber erreicht die verbleibende Route der Abrechnung");

  for (const { methode, pfad } of GESTRICHENE_ROUTEN) {
    const antwort = await hermes.anfrage(pfad, { method: methode, headers: { cookie: sitzung } });
    assert.equal(antwort.status, HTTP_NICHT_GEFUNDEN, `${methode} ${pfad}: die Kostenkorrektur ist gestrichen, die Route antwortet 404`);
  }
});
