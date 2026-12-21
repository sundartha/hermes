import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import express from "express";

import { ROOT } from "../helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
import { startEmpfaenger } from "./otlp-empfaenger.js";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { anfrageMessung } from "../../src/utils/anfrage-messung.ts";

const ZAEHLER = "hermes.http.server.ohne_route";
const SKRIPT = path.join(ROOT, "scripts", "betrieb-pruefen.mjs");

async function mitTelemetrie(lauf) {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({
    url: empfaenger.url,
    benutzer: "123456",
    token: TOKEN,
    instanzKennung: "instanz-ohne-route",
    version: "v-ohne-route",
  });
  try {
    return await lauf({ telemetrie, empfaenger });
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
  }
}

const metrikenVon = (exporte) =>
  exporte
    .flatMap((e) => e.resourceMetrics)
    .flatMap((r) => r.scopeMetrics)
    .flatMap((m) => m.metrics);
const punkteVon = (exporte) => metrikenVon(exporte).filter((m) => m.name === ZAEHLER).flatMap((m) => m.sum.dataPoints);
const labelsVon = (punkt) => Object.fromEntries(punkt.attributes.map((a) => [a.key, a.value.stringValue]));
const summe = (punkte) => punkte.reduce((s, p) => s + Number(p.asInt ?? p.asDouble), 0);

function messe(telemetrie, req, status = 404) {
  const res = new EventEmitter();
  res.statusCode = status;
  anfrageMessung(telemetrie)(req, res, () => {});
  res.emit("close");
}

test("Anfragen ohne Express-Muster zaehlen je Anfrage genau einmal mit method und status_class", async () => {
  await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    messe(telemetrie, { method: "GET", originalUrl: "/gibt-es-nicht" });
    messe(telemetrie, { method: "POST", originalUrl: "/gibt/es/nicht/4711?x=1" }, 500);
    messe(telemetrie, { method: "GET" });
    await telemetrie.spuele();
    const punkte = punkteVon(empfaenger.exporte);
    assert.equal(summe(punkte), 3);
    const labels = punkte.map(labelsVon).sort((a, b) => a.method.localeCompare(b.method));
    assert.deepEqual(labels, [
      { method: "GET", status_class: "4xx" },
      { method: "POST", status_class: "5xx" },
    ]);
    assert.equal(summe(punkte.filter((p) => labelsVon(p).method === "GET")), 2);
  });
});

test("Anfragen mit Express-Muster erhoehen den Zaehler nicht", async () => {
  await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    messe(telemetrie, { method: "GET", originalUrl: "/api/calls/4711", route: { path: "/api/calls/:id" } }, 200);
    await telemetrie.spuele();
    assert.equal(summe(punkteVon(empfaenger.exporte)), 0);
  });
});

test("Echte Express-App: nur der 404 zaehlt, ohne route-Label und ohne Pfad", async () => {
  await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    const app = express();
    app.use(anfrageMessung(telemetrie));
    app.get("/ok/:id", (req, res) => res.send("ok"));
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const holen = (pfad) => abrufMitFrist(`http://127.0.0.1:${server.address().port}${pfad}`).then((r) => r.text());
    await holen("/ok/4711");
    await holen("/telefon/%2B4915112345678?x=1");
    await new Promise((fertig) => server.close(fertig));
    await telemetrie.spuele();
    const punkte = punkteVon(empfaenger.exporte);
    assert.equal(summe(punkte), 1);
    assert.deepEqual(punkte.map(labelsVon), [{ method: "GET", status_class: "4xx" }]);
    assert.ok(!JSON.stringify(empfaenger.exporte).includes("4915112345678"));
  });
});

test("Das Panel Anfragen ohne Route deckt den Zaehler: ohne den Ausdruck meldet die Pruefung ihn", () => {
  const wurzel = fs.mkdtempSync(path.join(os.tmpdir(), "ohne-route-panel-"));
  const ziel = path.join(wurzel, "docs", "betrieb", "grafana");
  fs.mkdirSync(path.join(wurzel, "src", "utils"), { recursive: true });
  fs.cpSync(path.join(ROOT, "docs", "betrieb"), path.join(wurzel, "docs", "betrieb"), { recursive: true });
  for (const quelle of ["telemetrie.ts", "betriebsmessung.ts"]) {
    fs.copyFileSync(path.join(ROOT, "src", "utils", quelle), path.join(wurzel, "src", "utils", quelle));
  }
  const lauf = () => spawnSync(process.execPath, [SKRIPT, "--panels", "--wurzel", wurzel], { encoding: "utf8" });
  assert.equal(lauf().status, 0);
  const datei = path.join(ziel, "dashboard.json");
  const dashboard = JSON.parse(fs.readFileSync(datei, "utf8"));
  const panel = dashboard.panels.find((p) => p.title === "Anfragen ohne Route");
  panel.targets[0].expr = "sum(rate(hermes_http_server_duration_milliseconds_count[5m]))";
  fs.writeFileSync(datei, JSON.stringify(dashboard));
  const befund = lauf();
  assert.match(befund.stdout + befund.stderr, /hermes\.http\.server\.ohne_route: kein Panel/);
});

test("Wiederholte und ueberzaehlige Muster zaehlen ebenfalls, je Anfrage einmal", async () => {
  await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    const mitMuster = anfrageMessung(telemetrie);
    const sende = (url) => {
      const res = new EventEmitter();
      res.statusCode = 404;
      mitMuster({ method: "GET", originalUrl: url }, res, () => {});
      res.emit("close");
    };
    const anzahl = 50;
    for (let i = 0; i < anzahl; i += 1) sende(`/pfad-${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`);
    sende("/pfad-aa");
    sende("/zu-viel-1");
    await telemetrie.spuele();
    assert.equal(summe(punkteVon(empfaenger.exporte)), anzahl + 2);
  });
});
