import assert from "node:assert/strict";
import { test } from "node:test";

import { MANDANT, NUMMERN, aufbau, eineGekaufteNummer } from "./zwei-server-hilfen.js";

const LAND_NICHT_LESBAR = { tabelle: "settings", bei: "lesen" };

test("Ist das Land des Kunden nicht lesbar, antwortet der Anstoss 503 persist_error, kauft keine Nummer und fragt den Anbieter nichts", async (t) => {
  const umgebung = await aufbau(t);
  const b = await umgebung.server();
  const stoerung = await umgebung.stoere(LAND_NICHT_LESBAR);

  const antwort = await b.ausloesen();
  await b.abarbeiten();
  await stoerung.beheben();

  assert.deepEqual(antwort, { status: 503, error: "persist_error" });
  assert.deepEqual(await umgebung.lesen(NUMMERN), [], "ohne frisch gelesenes Land wird keine Nummer angelegt");
  assert.equal(umgebung.telnyx.anfragen, 0, "ohne frisch gelesenes Land wird beim Anbieter nichts gesucht oder bestellt");
});

test("Ist das Land des Kunden nicht lesbar, kauft der Stundenabgleich keine Nummer und fragt den Anbieter nichts", async (t) => {
  const umgebung = await aufbau(t);
  await umgebung.ausfuehren("UPDATE tenant SET abo_zustand = 'aktiv'");
  const b = await umgebung.server();
  const stoerung = await umgebung.stoere(LAND_NICHT_LESBAR);

  await b.stundenabgleich();
  await b.abarbeiten();
  await stoerung.beheben();

  assert.deepEqual(await umgebung.lesen(NUMMERN), [], "ohne frisch gelesenes Land wird keine Nummer angelegt");
  assert.equal(umgebung.telnyx.anfragen, 0, "ohne frisch gelesenes Land wird beim Anbieter nichts gesucht oder bestellt");
});

test("Ist das Land nach einem Lesefehler wieder lesbar, kauft der naechste Anstoss genau eine Nummer", async (t) => {
  const umgebung = await aufbau(t);
  const b = await umgebung.server();
  const stoerung = await umgebung.stoere(LAND_NICHT_LESBAR);
  await b.ausloesen();
  await b.abarbeiten();
  await stoerung.beheben();

  const antwort = await b.ausloesen();
  await b.abarbeiten();

  assert.equal(antwort.status, 200, JSON.stringify(antwort));
  await eineGekaufteNummer(umgebung, antwort);
});

test("Aendert Server A das Land des Kunden nach dem Start von Server B, kauft B im Kaufland des neuen Landes", async (t) => {
  const umgebung = await aufbau(t);
  const b = await umgebung.server();
  await umgebung.ausfuehren(`UPDATE tenant SET country = 'CA', timezone = 'America/Toronto' WHERE id = '${MANDANT}'`);

  const antwort = await b.ausloesen();
  await b.abarbeiten();

  assert.equal(antwort.status, 200, JSON.stringify(antwort));
  await eineGekaufteNummer(umgebung, antwort);
  assert.deepEqual(await umgebung.lesen("SELECT country FROM number"), [{ country: "CA" }]);
});
