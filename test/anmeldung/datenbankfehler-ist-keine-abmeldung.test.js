import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { anmelden, startHermesMitAnmeldung } from "../sicherheit/hermes-mit-anmeldung.js";

const HTTP_OK = 200;
const HTTP_NO_CONTENT = 204;
const HTTP_UNAUTHORIZED = 401;
const HTTP_SERVER_ERROR = 500;
const KUNDENSTAND = { pfad: "/api/self-service/state" };
const ABMELDEN = { pfad: "/auth/logout", method: "POST" };
const KASSE = {
  pfad: "/api/self-service/billing/checkout-bereit",
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: "{}",
};

const AUSFAELLE = [
  { was: "die Sitzung", tabelle: "session", anfrage: KUNDENSTAND },
  { was: "das Konto", tabelle: "account", anfrage: KUNDENSTAND },
  { was: "die Sitzung an der Kasse, die auch Besucher bedient,", tabelle: "session", anfrage: KASSE },
];

async function abrufen(hermes, { pfad, headers, ...rest }, cookie) {
  const antwort = await abrufMitFrist(`${hermes.url}${pfad}`, {
    ...rest,
    headers: { ...headers, ...(cookie && { Cookie: cookie }) },
  });
  return { status: antwort.status, text: await antwort.text() };
}

function fehlerlogMitlesen(t) {
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile.join(" ")));
  return zeilen;
}

const umbenennen = (hermes, von, nach) =>
  hermes.runner.withClient((client) => client.query(`ALTER TABLE ${von} RENAME TO ${nach}`));

for (const { was, tabelle, anfrage } of AUSFAELLE) {
  test(`Kann die Datenbank ${was} nicht lesen, bekommt ein angemeldeter Kunde einen Serverfehler statt „nicht angemeldet“`, async (t) => {
    const hermes = await startHermesMitAnmeldung(t);
    const cookie = await anmelden(hermes);
    assert.equal((await abrufen(hermes, KUNDENSTAND, cookie)).status, HTTP_OK, "Testaufbau: der Kunde ist angemeldet");

    const fehlerlog = fehlerlogMitlesen(t);
    await umbenennen(hermes, tabelle, `${tabelle}_weg`);
    const gestoert = await abrufen(hermes, anfrage, cookie);

    assert.equal(gestoert.status, HTTP_SERVER_ERROR);
    assert.deepEqual(JSON.parse(gestoert.text), { error: "internal_error" }, "weder Kundendaten noch Datenbankdetails");
    assert.match(fehlerlog.join("\n"), new RegExp(`relation "${tabelle}" does not exist`), "der Fehler steht im Log");
    assert.equal((await abrufen(hermes, KUNDENSTAND)).status, HTTP_UNAUTHORIZED, "ohne Sitzung bleibt es bei „nicht angemeldet“");

    await umbenennen(hermes, `${tabelle}_weg`, tabelle);
    assert.equal((await abrufen(hermes, KUNDENSTAND, cookie)).status, HTTP_OK, "nach der Störung gilt dieselbe Anmeldung weiter");
  });
}

test("Kann die Datenbank die Sitzung beim Abmelden nicht beenden, bekommt der Kunde einen Serverfehler, und nach der Störung klappt das Abmelden", async (t) => {
  const hermes = await startHermesMitAnmeldung(t);
  const cookie = await anmelden(hermes);
  fehlerlogMitlesen(t);
  await umbenennen(hermes, "session", "session_weg");

  const gestoert = await abrufen(hermes, ABMELDEN, cookie);

  assert.equal(gestoert.status, HTTP_SERVER_ERROR);
  assert.deepEqual(JSON.parse(gestoert.text), { error: "internal_error" }, "weder Kundendaten noch Datenbankdetails");
  await umbenennen(hermes, "session_weg", "session");
  assert.equal((await abrufen(hermes, KUNDENSTAND, cookie)).status, HTTP_OK, "die Sitzung gilt noch, der Serverfehler war also richtig");
  assert.equal((await abrufen(hermes, ABMELDEN, cookie)).status, HTTP_NO_CONTENT);
  assert.equal((await abrufen(hermes, KUNDENSTAND, cookie)).status, HTTP_UNAUTHORIZED, "nach dem Abmelden gilt die Sitzung nicht mehr");
});
