import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { EventEmitter } from "node:events";
import express from "express";

import { abrufMitFrist } from "./antwortfrist.mjs";
import { KEINE_TELEMETRIE } from "../../src/utils/telemetrie.ts";
import { anfrageMessung } from "../../src/utils/anfrage-messung.ts";

const NS_JE_MS = 1_000_000n;
const STUNDE_MS = 3_600_000;
const GRENZE_MS = 250;
const MAX_JE_STUNDE = 20;

function aufbau(telemetrie = KEINE_TELEMETRIE) {
  const zeilen = [];
  const uhr = { nanos: 0n, jetzt: 10 * STUNDE_MS + 5 };
  const middleware = anfrageMessung(telemetrie, {
    zeit: { hrtime: () => uhr.nanos, jetzt: () => uhr.jetzt },
    schreibe: (zeile) => zeilen.push(zeile),
  });
  const anfrage = (dauerMs, req = {}, status = 200) => {
    const res = new EventEmitter();
    res.statusCode = status;
    middleware({ method: "GET", originalUrl: "/x", ...req }, res, () => {});
    uhr.nanos += BigInt(Math.round(dauerMs * 1000)) * (NS_JE_MS / 1000n);
    res.emit("close");
  };
  return { zeilen, uhr, anfrage };
}

test("Anfrage bis 250 ms schreibt keine Zeile, ab 251 ms genau eine", () => {
  const { zeilen, anfrage } = aufbau();
  anfrage(0);
  anfrage(GRENZE_MS);
  assert.deepEqual(zeilen, []);
  anfrage(GRENZE_MS + 1);
  assert.equal(zeilen.length, 1);
});

test("Langsame Anfrage: Zeile mit Route, Methode, Status und Dauer, ohne Abfrage und Kopfzeilen", () => {
  const { zeilen, anfrage } = aufbau();
  anfrage(300, { method: "POST", originalUrl: "/gibt/es/nicht/4711?token=geheim", headers: { authorization: "Bearer geheim" }, body: { nummer: "+4915112345678" } }, 404);
  assert.deepEqual(zeilen, ['[langsam] {"route":"/gibt/es/nicht/:id","method":"POST","status":404,"dauerMs":300}']);
});

test("Langsame Anfrage mit Express-Muster nennt das Muster", () => {
  const { zeilen, anfrage } = aufbau();
  anfrage(400.4, { originalUrl: "/api/calls/4711", route: { path: "/api/calls/:id" } });
  assert.deepEqual(zeilen, ['[langsam] {"route":"/api/calls/:id","method":"GET","status":200,"dauerMs":400}']);
});

test("Je Stunde hoechstens 20 Zeilen, mit jeder vollen Stunde beginnt der Zaehler neu", () => {
  const { zeilen, uhr, anfrage } = aufbau();
  for (let i = 0; i < MAX_JE_STUNDE + 5; i += 1) anfrage(500);
  assert.equal(zeilen.length, MAX_JE_STUNDE);
  uhr.jetzt = 11 * STUNDE_MS - 1;
  anfrage(500);
  assert.equal(zeilen.length, MAX_JE_STUNDE);
  uhr.jetzt = 11 * STUNDE_MS;
  for (let i = 0; i < MAX_JE_STUNDE + 5; i += 1) anfrage(500);
  assert.equal(zeilen.length, 2 * MAX_JE_STUNDE);
});

test("Schnelle Anfragen verbrauchen das Stundenkontingent nicht", () => {
  const { zeilen, anfrage } = aufbau();
  for (let i = 0; i < 3 * MAX_JE_STUNDE; i += 1) anfrage(10);
  for (let i = 0; i < MAX_JE_STUNDE; i += 1) anfrage(500);
  assert.equal(zeilen.length, MAX_JE_STUNDE);
});

test("Die Zeile haengt nicht an der Messung: auch mit aktiver Telemetrie genau eine Zeile und eine Messung", () => {
  const gemessen = [];
  const { zeilen, anfrage } = aufbau({ ...KEINE_TELEMETRIE, aktiv: true, messeAnfrage: (m) => gemessen.push(m) });
  anfrage(300);
  assert.equal(zeilen.length, 1);
  assert.deepEqual(gemessen, [{ route: "/x", method: "GET", status: 200, dauerMs: 300 }]);
});

test("Ohne aktive Messung wird nichts gemessen, die Zeile kommt trotzdem", () => {
  const gemessen = [];
  const { zeilen, anfrage } = aufbau({ ...KEINE_TELEMETRIE, messeAnfrage: (m) => gemessen.push(m) });
  anfrage(300);
  assert.equal(zeilen.length, 1);
  assert.deepEqual(gemessen, []);
});

test("Echte Express-App ohne Messung: schnelle Anfrage schreibt keine Zeile ins Log", async () => {
  const zeilen = [];
  const app = express();
  app.use(anfrageMessung(KEINE_TELEMETRIE, { schreibe: (z) => zeilen.push(z) }));
  app.get("/ok/:id", (req, res) => res.send("ok"));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  await abrufMitFrist(`http://127.0.0.1:${server.address().port}/ok/1`).then((r) => r.text());
  await new Promise((fertig) => server.close(fertig));
  assert.deepEqual(zeilen, []);
});

test("Ohne eingespeisten Schreibweg geht die Zeile genau einmal an console.log", () => {
  const log = mock.method(console, "log", () => {});
  try {
    const uhr = { nanos: 0n };
    const middleware = anfrageMessung(KEINE_TELEMETRIE, { zeit: { hrtime: () => uhr.nanos, jetzt: () => 10 * STUNDE_MS } });
    const res = new EventEmitter();
    res.statusCode = 503;
    middleware({ method: "PUT", originalUrl: "/x" }, res, () => {});
    uhr.nanos += 300n * NS_JE_MS;
    res.emit("close");
    assert.equal(log.mock.callCount(), 1);
    const { arguments: argumente } = log.mock.calls[0];
    assert.deepEqual(argumente, ['[langsam] {"route":"/x","method":"PUT","status":503,"dauerMs":300}']);
  } finally {
    log.mock.restore();
  }
});

test("Ohne eingespeiste Zeit misst die echte Uhr eine endliche Dauer und schreibt bei schneller Anfrage nichts", () => {
  const gemessen = [];
  const zeilen = [];
  const telemetrie = { ...KEINE_TELEMETRIE, aktiv: true, messeAnfrage: (m) => gemessen.push(m) };
  const middleware = anfrageMessung(telemetrie, { schreibe: (zeile) => zeilen.push(zeile) });
  const res = new EventEmitter();
  res.statusCode = 200;
  middleware({ method: "GET", originalUrl: "/x" }, res, () => {});
  res.emit("close");
  assert.equal(gemessen.length, 1);
  assert.ok(Number.isFinite(gemessen[0].dauerMs));
  assert.ok(gemessen[0].dauerMs >= 0);
  assert.deepEqual(zeilen, []);
});

test("Ohne eingespeiste Zeit zaehlt die echte Uhr die Stunde: langsame Anfragen bleiben bei 20 Zeilen", () => {
  const stand = { nanos: 0n };
  const uhr = mock.method(process.hrtime, "bigint", () => stand.nanos);
  try {
    const zeilen = [];
    const middleware = anfrageMessung(KEINE_TELEMETRIE, { schreibe: (zeile) => zeilen.push(zeile) });
    for (let i = 0; i < MAX_JE_STUNDE + 5; i += 1) {
      const res = new EventEmitter();
      res.statusCode = 200;
      middleware({ method: "GET", originalUrl: "/x" }, res, () => {});
      stand.nanos += 300n * NS_JE_MS;
      res.emit("close");
    }
    assert.equal(zeilen.length, MAX_JE_STUNDE);
  } finally {
    uhr.mock.restore();
  }
});
