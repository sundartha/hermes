import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import http from "node:http";
import express from "express";

import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
import { startEmpfaenger } from "./otlp-empfaenger.js";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { anfrageMessung } from "../../src/utils/anfrage-messung.ts";

const ANFRAGE_DAUER = "hermes.http.server.duration";
const MAX_MUSTER = 50;

async function mitTelemetrie(lauf) {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({
    url: empfaenger.url,
    benutzer: "123456",
    token: TOKEN,
    instanzKennung: "instanz-muster",
    version: "v-muster",
  });
  try {
    return await lauf({ telemetrie, empfaenger });
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
  }
}

const routenWerte = (exporte) =>
  new Set(
    exporte
      .flatMap((e) => e.resourceMetrics)
      .flatMap((r) => r.scopeMetrics)
      .flatMap((s) => s.metrics)
      .filter((m) => m.name === ANFRAGE_DAUER)
      .flatMap((m) => m.histogram.dataPoints)
      .map((p) => p.attributes.find((a) => a.key === "route").value.stringValue),
  );

function messe(telemetrie, req) {
  const res = new EventEmitter();
  res.statusCode = 404;
  anfrageMessung(telemetrie)(req, res, () => {});
  res.emit("close");
}

const FAELLE = [
  ["/gibt/es/nicht/4711?x=1", "/gibt/es/nicht/:id"],
  ["/gibt/es/nicht", "/gibt/es/nicht"],
  ["/api/calls/%2B4915112345678", "/api/calls/:id"],
  ["/api/calls/+4915112345678/status", "/api/calls/:id/…"],
  ["/a/b/c/4711", "/a/b/c/:id"],
  ["/a/b/c/4711/x", "/a/b/c/…"],
  ["/abcdefghijklmnop", "/:id"],
  ["/favicon.ico", "/favicon.ico"],
  [`/${"x.".repeat(19)}xx`, `/${"x.".repeat(19)}xx`],
  [`/${"x.".repeat(19)}xxy`, "/:id"],
  ["/geheim/abcdef0123456789abcdef", "/geheim/:id"],
  ["/geheim/AbCdEfGhIjKlMnOpQr", "/geheim/:id"],
  ["/geheim/abcdefghijklmno", "/geheim/abcdefghijklmno"],
  ["/a/b/c/d", "/a/b/c/…"],
  ["/a/b/c/d/e/f?token=zzz", "/a/b/c/…"],
  ["/a/b/c", "/a/b/c"],
  ["/", "/"],
  ["//", "/"],
  ["/x/y#anker", "/x/y"],
  ["/wp-admin/ü", "/wp-admin/:id"],
  ["/v2/ping", "/:id/ping"],
];

test("Anfrage ohne Express-Muster: der Pfad wird als Muster ohne Werte gemessen", async () => {
  for (const [url, erwartet] of FAELLE) {
    await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
      messe(telemetrie, { method: "GET", originalUrl: url });
      await telemetrie.spuele();
      assert.deepEqual([...routenWerte(empfaenger.exporte)], [erwartet], url);
    });
  }
});

test("Anfrage ohne Express-Muster und ohne Pfad heisst unbekannt", async () => {
  await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    messe(telemetrie, { method: "GET" });
    messe(telemetrie, { method: "GET", originalUrl: 5 });
    await telemetrie.spuele();
    assert.deepEqual([...routenWerte(empfaenger.exporte)], ["unbekannt"]);
  });
});

test("Anfrage mit Express-Muster behaelt das Muster, auch bei fremdem Pfad", async () => {
  await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    messe(telemetrie, { method: "GET", originalUrl: "/api/calls/4711", route: { path: "/api/calls/:id" } });
    await telemetrie.spuele();
    assert.deepEqual([...routenWerte(empfaenger.exporte)], ["/api/calls/:id"]);
  });
});

test("Muster ohne Express-Route: hoechstens 50 verschiedene, jedes weitere heisst andere", async () => {
  await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    const mitMuster = anfrageMessung(telemetrie);
    const sende = (url) => {
      const res = new EventEmitter();
      res.statusCode = 404;
      mitMuster({ method: "GET", originalUrl: url }, res, () => {});
      res.emit("close");
    };
    for (let i = 0; i < MAX_MUSTER; i += 1) sende(`/pfad-${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`);
    sende("/pfad-aa");
    sende("/zu-viel-1");
    sende("/zu-viel-2");
    await telemetrie.spuele();
    const werte = routenWerte(empfaenger.exporte);
    assert.equal(werte.size, MAX_MUSTER + 1);
    assert.ok(werte.has("andere"));
    assert.ok(werte.has("/pfad-aa"));
    assert.ok(!werte.has("/zu-viel-1"));
  });
});

test("Echte Express-App: 404 mit Zahl und Abfrage landet unter dem Muster", async () => {
  await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    const app = express();
    app.use(anfrageMessung(telemetrie));
    app.get("/ok/:id", (req, res) => res.send("ok"));
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const holen = (pfad) =>
      new Promise((resolve) => {
        http.get({ host: "127.0.0.1", port: server.address().port, path: pfad }, (res) => {
          res.resume();
          res.on("close", resolve);
        });
      });
    await holen("/gibt/es/nicht/4711?x=1");
    await holen("/ok/4711");
    await new Promise((fertig) => server.close(fertig));
    await telemetrie.spuele();
    assert.deepEqual([...routenWerte(empfaenger.exporte)].sort(), ["/gibt/es/nicht/:id", "/ok/:id"]);
  });
});
