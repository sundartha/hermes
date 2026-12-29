import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import express from "express";

import { abrufMitFrist } from "./antwortfrist.mjs";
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

const alleMetriken = (exporte) =>
  exporte.flatMap((e) => e.resourceMetrics).flatMap((r) => r.scopeMetrics).flatMap((m) => m.metrics);
const routeVon = (punkt) => punkt.attributes.find((a) => a.key === "route");
const routenWerte = (exporte) => {
  const dauer = alleMetriken(exporte).filter((m) => m.name === ANFRAGE_DAUER);
  return new Set(dauer.flatMap((m) => m.histogram.dataPoints).map((p) => routeVon(p).value.stringValue));
};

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
  ["/x/y?a=1\nb=2", "/x/y"],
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

test("Muster ohne Express-Route: bei voller Menge bleiben bekannte Muster und unbekannt, nur neue heissen andere", async () => {
  await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    const mitMuster = anfrageMessung(telemetrie);
    const sende = (req) => {
      const res = new EventEmitter();
      res.statusCode = 404;
      mitMuster({ method: "GET", ...req }, res, () => {});
      res.emit("close");
    };
    const muster = [];
    for (let i = 0; i < MAX_MUSTER; i += 1) muster.push(`/pfad-${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`);
    for (const m of muster) sende({ originalUrl: m });
    sende({ originalUrl: "/pfad-aa" });
    sende({});
    await telemetrie.spuele();
    assert.deepEqual([...routenWerte(empfaenger.exporte)].sort(), [...muster, "unbekannt"].sort());
    sende({ originalUrl: "/zu-viel-1" });
    await telemetrie.spuele();
    assert.ok(routenWerte(empfaenger.exporte).has("andere"));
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
    const holen = (pfad) => abrufMitFrist(`http://127.0.0.1:${server.address().port}${pfad}`).then((r) => r.text());
    await holen("/gibt/es/nicht/4711?x=1");
    await holen("/ok/4711");
    await new Promise((fertig) => server.close(fertig));
    await telemetrie.spuele();
    assert.deepEqual([...routenWerte(empfaenger.exporte)].sort(), ["/gibt/es/nicht/:id", "/ok/:id"]);
  });
});

const TELEFONNUMMER = "4915112345678";
const buchstabe = (stelle) => String.fromCharCode(97 + stelle);
const erfundenePfade = (anzahl) =>
  Array.from({ length: anzahl }, (_, i) => `/erfunden-${buchstabe(i % 26)}${buchstabe(Math.floor(i / 26))}`);

const attributeVon = (punkt) => Object.fromEntries(punkt.attributes.map((a) => [a.key, a.value.stringValue]));
const abgewieseneRouten = (exporte) => {
  const dauer = alleMetriken(exporte).filter((m) => m.name === ANFRAGE_DAUER);
  const reihen = dauer.flatMap((m) => m.histogram.dataPoints).map(attributeVon);
  const abgewiesene = reihen.filter((reihe) => reihe.status_class === "429");
  return abgewiesene.map((reihe) => reihe.route).sort();
};

async function messeAntworten(antworten) {
  return mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    const messung = anfrageMessung(telemetrie);
    for (const { status, pfad, route } of antworten) {
      const res = new EventEmitter();
      res.statusCode = status;
      messung({ method: "GET", originalUrl: pfad, ...(route && { route: { path: route } }) }, res, () => {});
      res.emit("close");
    }
    await telemetrie.spuele();
    return [...empfaenger.exporte];
  });
}

test("Nach 50 unbekannten Pfaden mit 404 steht eine Abweisung der Anmeldung unter /auth/login, nicht unter andere", async () => {
  const exporte = await messeAntworten([
    ...erfundenePfade(50).map((pfad) => ({ status: 404, pfad })),
    { status: 429, pfad: "/auth/login" },
  ]);
  assert.deepEqual(abgewieseneRouten(exporte), ["/auth/login"]);
});

test("Werden 60 erfundene Pfade abgewiesen, stehen 50 davon mit eigener Route in den Messwerten und der Rest als andere", async () => {
  const pfade = erfundenePfade(60);
  const exporte = await messeAntworten(pfade.map((pfad) => ({ status: 429, pfad })));
  assert.deepEqual(abgewieseneRouten(exporte), ["andere", ...pfade.slice(0, 50)].sort());
});

test("Eine schon einmal beantwortete Anmeldung behaelt bei einer Abweisung ihre Route, auch nach 60 abgewiesenen erfundenen Pfaden", async () => {
  const pfade = erfundenePfade(60);
  const exporte = await messeAntworten([
    { status: 200, pfad: "/auth/login", route: "/auth/login" },
    ...pfade.map((pfad) => ({ status: 429, pfad })),
    { status: 429, pfad: "/auth/login" },
  ]);
  assert.deepEqual(abgewieseneRouten(exporte), ["/auth/login", "andere", ...pfade.slice(0, 50)].sort());
});

test("Eine schon ausgelieferte Webseite behaelt bei einer Abweisung ihre Route, auch nach 60 abgewiesenen erfundenen Pfaden", async () => {
  const pfade = erfundenePfade(60);
  const exporte = await messeAntworten([
    { status: 200, pfad: "/preise" },
    ...pfade.map((pfad) => ({ status: 429, pfad })),
    { status: 429, pfad: "/preise" },
  ]);
  assert.deepEqual(abgewieseneRouten(exporte), ["/preise", "andere", ...pfade.slice(0, 50)].sort());
});

test("Eine schon erreichte Route mit Wert im Pfad steht bei einer Abweisung unter ihrem Muster, die Telefonnummer steht nirgends", async () => {
  const pfade = erfundenePfade(60);
  const exporte = await messeAntworten([
    { status: 200, pfad: "/api/calls/call_1", route: "/api/calls/:callId" },
    ...pfade.map((pfad) => ({ status: 429, pfad })),
    { status: 429, pfad: `/api/calls/+${TELEFONNUMMER}` },
  ]);
  assert.deepEqual(abgewieseneRouten(exporte), ["/api/calls/:id", "andere", ...pfade.slice(0, 50)].sort());
  assert.ok(!JSON.stringify(exporte).includes(TELEFONNUMMER), "die Telefonnummer steht im Export");
});
