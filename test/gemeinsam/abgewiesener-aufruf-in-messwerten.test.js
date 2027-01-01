import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { makeAbschaltweiche } from "../../src/abschaltweiche.js";
import { installGlobalMiddleware } from "../../src/app.js";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { mitRoutenServer } from "../anrufe/routen-server.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
import { metrikenVon, startEmpfaenger } from "./otlp-empfaenger.js";

const EIN_AUFRUF_JE_MINUTE = { safety: { rateLimitPerMin: 1 }, server: {} };
const BESUCHER = { headers: { "x-forwarded-for": "203.0.113.5" } };

const attributeVon = (punkt) => Object.fromEntries(punkt.attributes.map((a) => [a.key, a.value.stringValue]));
const metrikMitNamen = (exporte, name) => exporte.flatMap(metrikenVon).filter((metrik) => metrik.name === name);
const gemesseneAntworten = (exporte) => {
  const dauer = metrikMitNamen(exporte, "hermes.http.server.duration");
  const reihen = dauer.flatMap((metrik) => metrik.histogram.dataPoints).map(attributeVon);
  return reihen.sort((a, b) => a.route.localeCompare(b.route));
};
const antwortenOhneRoute = (exporte) =>
  metrikMitNamen(exporte, "hermes.http.server.ohne_route").flatMap((metrik) => metrik.sum.dataPoints).map(attributeVon);

async function statusFuerBesucher(adresse) {
  const antwort = await abrufMitFrist(adresse, BESUCHER);
  await antwort.text();
  return antwort.status;
}

test("Weist die allgemeine Grenze einen Besucher bei der Anmeldung ab, steht das als 429 mit /auth/login in den Messwerten", async (t) => {
  steuereTestUhr({ art: "anhalten" });
  const empfaenger = await startEmpfaenger();
  t.after(() => empfaenger.stop());
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, benutzer: "123456", token: TOKEN, instanzKennung: "instanz-abgewiesen" });
  t.after(() => telemetrie.stoppe());
  const router = express.Router();
  installGlobalMiddleware({ app: router, config: EIN_AUFRUF_JE_MINUTE, telemetrie });
  router.get("/preise", (_req, res) => res.send("Preise"));
  router.get("/auth/login", (_req, res) => res.send("Anmeldung"));

  await mitRoutenServer(router, async (url) => {
    const erlaubt = await abrufMitFrist(`${url}/preise`, BESUCHER);
    assert.equal(erlaubt.status, 200);
    await erlaubt.text();
    const abgewiesen = await abrufMitFrist(`${url}/auth/login`, BESUCHER);
    assert.equal(abgewiesen.status, 429);
    await abgewiesen.text();
  });
  await telemetrie.spuele();

  assert.deepEqual(gemesseneAntworten(empfaenger.exporte), [
    { route: "/auth/login", method: "GET", status_class: "429" },
    { route: "/preise", method: "GET", status_class: "2xx" },
  ]);
});

test("Weist Hermes beim Beenden einen Besucher mit 503 ab, steht das nicht in den Messwerten, ein echter Fehler davor schon", async (t) => {
  steuereTestUhr({ art: "anhalten" });
  const empfaenger = await startEmpfaenger();
  t.after(() => empfaenger.stop());
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, benutzer: "123456", token: TOKEN, instanzKennung: "instanz-beendet" });
  t.after(() => telemetrie.stoppe());
  const abschaltweiche = makeAbschaltweiche();
  const router = express.Router();
  installGlobalMiddleware({
    app: router,
    config: { safety: { rateLimitPerMin: 100 }, server: {} },
    telemetrie,
    abschaltweiche: abschaltweiche.middleware,
  });
  router.get("/api/plans", (_req, res) => res.status(500).end());
  router.get("/api/calls/:id", (_req, res) => res.send("Anruf"));

  await mitRoutenServer(router, async (url) => {
    assert.equal(await statusFuerBesucher(`${url}/api/plans`), 500);
    abschaltweiche.einschalten();
    assert.equal(await statusFuerBesucher(`${url}/api/calls/1`), 503);
  });
  await telemetrie.spuele();

  assert.deepEqual(gemesseneAntworten(empfaenger.exporte), [{ route: "/api/plans", method: "GET", status_class: "5xx" }]);
  assert.deepEqual(antwortenOhneRoute(empfaenger.exporte), []);
});
