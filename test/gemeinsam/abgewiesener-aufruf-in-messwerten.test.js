import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { installGlobalMiddleware } from "../../src/app.ts";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { mitRoutenServer } from "../anrufe/routen-server.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
import { metrikenVon, startEmpfaenger } from "./otlp-empfaenger.js";

const EIN_AUFRUF_JE_MINUTE = { safety: { rateLimitPerMin: 1 }, server: {} };
const BESUCHER = { headers: { "x-forwarded-for": "203.0.113.5" } };

const attributeVon = (punkt) => Object.fromEntries(punkt.attributes.map((a) => [a.key, a.value.stringValue]));
const gemesseneAntworten = (exporte) => {
  const dauer = exporte.flatMap(metrikenVon).filter((metrik) => metrik.name === "hermes.http.server.duration");
  const reihen = dauer.flatMap((metrik) => metrik.histogram.dataPoints).map(attributeVon);
  return reihen.sort((a, b) => a.route.localeCompare(b.route));
};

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

test("Scheitert ein Aufruf mit einem echten Serverfehler, steht er als 5xx mit seiner Route in den Messwerten", async (t) => {
  const empfaenger = await startEmpfaenger();
  t.after(() => empfaenger.stop());
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, benutzer: "123456", token: TOKEN, instanzKennung: "instanz-serverfehler" });
  t.after(() => telemetrie.stoppe());
  const router = express.Router();
  installGlobalMiddleware({ app: router, config: EIN_AUFRUF_JE_MINUTE, telemetrie });
  router.get("/api/plans", (_req, res) => res.status(500).end());

  await mitRoutenServer(router, async (url) => {
    const gescheitert = await abrufMitFrist(`${url}/api/plans`, BESUCHER);
    assert.equal(gescheitert.status, 500);
    await gescheitert.text();
  });
  await telemetrie.spuele();

  assert.deepEqual(gemesseneAntworten(empfaenger.exporte), [{ route: "/api/plans", method: "GET", status_class: "5xx" }]);
});
