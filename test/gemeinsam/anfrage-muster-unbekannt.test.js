import assert from "node:assert/strict";
import { test } from "node:test";
import { EventEmitter } from "node:events";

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

const URLS = [
  "/gibt/es/nicht/4711?x=1",
  "/gibt/es/nicht",
  "/api/calls/%2B4915112345678",
  "/api/calls/+4915112345678/status",
  "/a/b/c/4711",
  "/a/b/c/4711/x",
  "/a/b/c/d",
  "/a/b/c/d/e/f?token=zzz",
  "/a/b/c",
  "/abcdefghijklmnop",
  "/x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.xxy",
  "/x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.xx",
  "/favicon.ico",
  "/geheim/abcdef0123456789abcdef",
  "/geheim/AbCdEfGhIjKlMnOpQr",
  "/geheim/abcdefghijklmno",
  "/",
  "//",
  "/x/y#anker",
  "/x/y?a=1\nb=2",
  "/wp-admin/ü",
  "/v2/ping",
];
const ANZAHL_JE_MUSTER = {
  "/gibt/es/nicht/:id": 1,
  "/gibt/es/nicht": 1,
  "/api/calls/:id": 1,
  "/api/calls/:id/…": 1,
  "/a/b/c/:id": 1,
  "/a/b/c/…": 3,
  "/a/b/c": 1,
  "/:id": 2,
  "/x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.xx": 1,
  "/favicon.ico": 1,
  "/geheim/:id": 2,
  "/geheim/abcdefghijklmno": 1,
  "/": 2,
  "/x/y": 2,
  "/wp-admin/:id": 1,
  "/:id/ping": 1,
};
const anzahlJeRoute = (exporte) => {
  const dauer = alleMetriken(exporte.slice(-1)).find((m) => m.name === ANFRAGE_DAUER);
  return Object.fromEntries(dauer.histogram.dataPoints.map((p) => [routeVon(p).value.stringValue, Number(p.count)]));
};

test("Anfragen ohne Express-Muster werden unter dem Muster ihres Pfads gezählt, ohne Nummern, Schlüssel und Abfragen", async () => {
  await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    for (const url of URLS) messe(telemetrie, { method: "GET", originalUrl: url });
    await telemetrie.spuele();
    assert.deepEqual(anzahlJeRoute(empfaenger.exporte), ANZAHL_JE_MUSTER);
  });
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
