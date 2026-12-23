import assert from "node:assert/strict";
import { test } from "node:test";

import { MANDANT, NUMMERN, aufbau, eineGekaufteNummer } from "./zwei-server-hilfen.js";

const FRISCHE_LESUNG_DER_KUNDENZEILE = /FROM tenant t\s+RIGHT JOIN/;

const KAUFANLAESSE = [
  ["der Anstoss", (server) => server.ausloesen()],
  ["der Stundenabgleich", (server) => server.stundenabgleich()],
];

for (const [anlass, starten] of KAUFANLAESSE) {
  test(`Ist das Land des Kunden nicht lesbar, kauft ${anlass} keine Nummer und fragt den Anbieter nichts`, async (t) => {
    const umgebung = await aufbau(t);
    await umgebung.ausfuehren("UPDATE tenant SET abo_zustand = 'aktiv'");
    const b = await umgebung.server();
    b.stoerung.bei = FRISCHE_LESUNG_DER_KUNDENZEILE;

    await starten(b);
    await b.abarbeiten();

    assert.deepEqual(await umgebung.lesen(NUMMERN), [], "ohne frisch gelesenes Land wird keine Nummer angelegt");
    assert.equal(umgebung.telnyx.anfragen, 0, "ohne frisch gelesenes Land wird beim Anbieter nichts gesucht oder bestellt");
  });
}

test("Ist das Land des Kunden nicht lesbar, antwortet der Anstoss mit persist_error", async (t) => {
  const umgebung = await aufbau(t);
  const b = await umgebung.server();
  b.stoerung.bei = FRISCHE_LESUNG_DER_KUNDENZEILE;

  const antwort = await b.ausloesen();
  await b.abarbeiten();

  assert.deepEqual(antwort, { status: 503, error: "persist_error" });
});

test("Ist das Land nach einem Lesefehler wieder lesbar, kauft der naechste Anstoss genau eine Nummer", async (t) => {
  const umgebung = await aufbau(t);
  const b = await umgebung.server();
  b.stoerung.bei = FRISCHE_LESUNG_DER_KUNDENZEILE;
  await b.ausloesen();
  await b.abarbeiten();

  b.stoerung.bei = null;
  const antwort = await b.ausloesen();
  await b.abarbeiten();

  assert.equal(antwort.status, 200, JSON.stringify(antwort));
  await eineGekaufteNummer(umgebung, antwort);
});

test("Aendert Server A das Land des Kunden nach dem Start von Server B, kauft B im Kaufland des neuen Landes (heute immer US)", async (t) => {
  const umgebung = await aufbau(t);
  const b = await umgebung.server();
  await umgebung.ausfuehren(`UPDATE tenant SET country = 'DE', timezone = 'Europe/Berlin' WHERE id = '${MANDANT}'`);

  const antwort = await b.ausloesen();
  await b.abarbeiten();

  assert.equal(antwort.status, 200, JSON.stringify(antwort));
  await eineGekaufteNummer(umgebung, antwort);
  assert.deepEqual(await umgebung.lesen("SELECT country FROM number"), [{ country: "US" }], "nur US ist kaufbar (KAUFBARE_LAENDER)");
});
