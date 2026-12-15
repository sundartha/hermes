import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";

import { starteHermesMitPglite } from "./server-mit-testdatenbank.js";

const ZEITGRENZE_MS = 120_000;
const EIGENE_AKTION = "warte_auf_protokoll_ereignis_eigene_aktion";
const ANDERE_AKTION = "warte_auf_protokoll_ereignis_andere_aktion";
const VORHANDENE_AKTION = "warte_auf_protokoll_ereignis_vorhandene_aktion";
const OHNE_TESTKONTEXT = /braucht den Testkontext/;
const NOCH_OFFEN = Symbol("noch offen");

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "" });

const protokollieren = (hermes, aktion, detail) =>
  hermes.db.query("INSERT INTO audit_log (actor_sub, tenant_id, action, detail) VALUES ($1, $2, $3, $4)", ["warte-test", null, aktion, detail]);

test("serverImportieren: Hermes im selben Prozess lauscht nach dem Start auf einer Adresse", { timeout: ZEITGRENZE_MS }, async () => {
  const hermes = laufendesHermes();
  const antwort = await hermes.anfrage("/healthz");
  await antwort.arrayBuffer();
  assert.ok(antwort.status > 0, "der importierte Server beantwortet eine Anfrage auf seiner Adresse");
});

test("warteAufProtokoll mit Kontext: ein fremder Eintrag lässt das Warten offen, erst der passende Eintrag beendet es mit genau einem Treffer", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = laufendesHermes();
  const warten = hermes.warteAufProtokoll(EIGENE_AKTION, () => true, t);

  const fremdeAenderung = once(hermes.ereignisse, "aenderung");
  await protokollieren(hermes, ANDERE_AKTION, "fremd");
  await fremdeAenderung;
  const zwischenstand = await Promise.race([warten, Promise.resolve(NOCH_OFFEN)]);
  assert.equal(zwischenstand, NOCH_OFFEN, "ohne passenden Eintrag bleibt warteAufProtokoll offen und gibt keine leere Liste zurück");

  await protokollieren(hermes, EIGENE_AKTION, "passend");
  const treffer = await warten;
  assert.equal(treffer.length, 1, "warteAufProtokoll endet mit genau dem einen passenden Eintrag");
  assert.equal(treffer[0].detail, "passend");
});

test("warteAufProtokoll ohne Testkontext scheitert sofort, auch wenn der passende Eintrag schon da ist", { timeout: ZEITGRENZE_MS }, async () => {
  const hermes = laufendesHermes();
  await protokollieren(hermes, VORHANDENE_AKTION, "vorhanden");

  await assert.rejects(async () => hermes.warteAufProtokoll(VORHANDENE_AKTION), OHNE_TESTKONTEXT, "warteAufProtokoll verlangt den Testkontext, statt auf eine eigene Frist auszuweichen");
});
