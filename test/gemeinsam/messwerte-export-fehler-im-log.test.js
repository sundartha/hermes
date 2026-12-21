import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { mock, test } from "node:test";

import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";

const BENUTZER = "987654";
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_NICHT_GEFUNDEN = 404;
const HTTP_OK = 200;
const HTTP_NICHT_VERFUEGBAR = 503;
const ERNEUT_VERSUCHEN_NACH_EINER_STUNDE_S = "3600";
const SPERRE_EINE_MINUTE_MS = 60_000;
const KNAPP_UNTER_EINER_MINUTE_MS = SPERRE_EINE_MINUTE_MS - 1;
const RESTLICHE_MILLISEKUNDE = 1;
const EXPORTE_INNERHALB_EINER_MINUTE = 3;
const ANTWORTTEXT_DES_EMPFAENGERS = "antwort-des-empfaengers-darf-nicht-ins-log";
const UNLESBARE_BYTES = "kein-http-sondern-rauschen\r\n\r\n";
const GROESSTE_ANTWORT_DES_EXPORTERS_BYTES = 4 * 1024 * 1024;
const UEBERGROSSE_ANTWORT_BYTES = GROESSTE_ANTWORT_DES_EXPORTERS_BYTES + 1;
const PRAEFIX = "[telemetrie]";
const KONSOLEN_KANAELE = ["log", "info", "warn", "error"];

function lauscheAufLoopback(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}/otlp`,
        port: String(port),
        stop: () => new Promise((fertig) => server.close(fertig)),
      });
    });
  });
}

function startAblehnenderEmpfaenger(status) {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(status, { "content-type": "text/plain" }).end(ANTWORTTEXT_DES_EMPFAENGERS);
    });
  });
  return lauscheAufLoopback(server);
}

function startVertroestenderEmpfaenger() {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(HTTP_NICHT_VERFUEGBAR, { "content-type": "text/plain", "retry-after": ERNEUT_VERSUCHEN_NACH_EINER_STUNDE_S }).end(ANTWORTTEXT_DES_EMPFAENGERS);
    });
  });
  return lauscheAufLoopback(server);
}

function startAnnehmenderEmpfaenger() {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(HTTP_OK, { "content-type": "application/json" }).end("{}");
    });
  });
  return lauscheAufLoopback(server);
}

function startUebergrosserEmpfaenger() {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.on("error", () => {});
      res.writeHead(HTTP_OK, { "content-type": "application/json" }).end(Buffer.alloc(UEBERGROSSE_ANTWORT_BYTES, "x"));
    });
  });
  server.on("clientError", () => {});
  return lauscheAufLoopback(server);
}

async function startRauschenderEmpfaenger() {
  const verbindungen = new Set();
  const server = net.createServer((verbindung) => {
    verbindungen.add(verbindung);
    verbindung.on("close", () => verbindungen.delete(verbindung));
    verbindung.on("error", () => {});
    verbindung.end(UNLESBARE_BYTES);
  });
  const empfaenger = await lauscheAufLoopback(server);
  const stop = () => {
    for (const verbindung of verbindungen) verbindung.destroy();
    return empfaenger.stop();
  };
  return { ...empfaenger, stop };
}

function schneideKonsoleMit(t) {
  const zeilen = [];
  for (const kanal of KONSOLEN_KANAELE) {
    const attrappe = mock.method(console, kanal, (...teile) => {
      zeilen.push(teile.map(String).join(" "));
    });
    t.after(() => attrappe.mock.restore());
  }
  return () => zeilen.filter((zeile) => zeile.includes(PRAEFIX));
}

function frischeUhr() {
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: SPERRE_EINE_MINUTE_MS });
}

async function mitTelemetrie(t, empfaenger, lauf) {
  t.after(() => empfaenger.stop());
  const telemetrieZeilen = schneideKonsoleMit(t);
  frischeUhr();
  const telemetrie = await starteTelemetrie({
    url: empfaenger.url,
    benutzer: BENUTZER,
    token: TOKEN,
    instanzKennung: "instanz-exportfehler",
    version: "v-exportfehler",
  });
  assert.equal(telemetrie.aktiv, true, "mit Adresse und Token laeuft die Telemetrie");
  const exportiere = async () => {
    telemetrie.messeAnfrage({ route: "/x", method: "GET", status: HTTP_OK, dauerMs: 1 });
    await telemetrie.spuele();
  };
  try {
    return await lauf({ exportiere, telemetrieZeilen });
  } finally {
    await telemetrie.stoppe();
  }
}

function assertOhneGeheimnisse(zeile, empfaenger) {
  assert.equal(zeile.includes("127.0.0.1"), false, "die Logzeile nennt den Host des Empfaengers nicht");
  assert.equal(zeile.includes(empfaenger.port), false, "die Logzeile nennt den Port des Empfaengers nicht");
  assert.equal(zeile.includes(empfaenger.url), false, "die Logzeile nennt die Adresse nicht");
  assert.equal(zeile.includes(BENUTZER), false, "die Logzeile nennt den Benutzer nicht");
  assert.equal(zeile.includes(TOKEN), false, "die Logzeile nennt das Token nicht");
  const anmeldung = Buffer.from(`${BENUTZER}:${TOKEN}`).toString("base64");
  assert.equal(zeile.includes(anmeldung), false, "die Logzeile nennt den Authorization-Kopf nicht");
  assert.equal(zeile.includes(ANTWORTTEXT_DES_EMPFAENGERS), false, "die Logzeile nennt den Antworttext des Empfaengers nicht");
}

for (const status of [HTTP_NICHT_ANGEMELDET, HTTP_NICHT_GEFUNDEN]) {
  test(`Lehnt der Empfaenger einen Export mit HTTP ${status} ab, steht genau eine [telemetrie]-Zeile mit ${status} im Log`, async (t) => {
    const empfaenger = await startAblehnenderEmpfaenger(status);
    await mitTelemetrie(t, empfaenger, async ({ exportiere, telemetrieZeilen }) => {
      await exportiere();
      const zeilen = telemetrieZeilen();
      assert.equal(zeilen.length, 1, `ein mit HTTP ${status} abgelehnter Export erzeugt genau eine [telemetrie]-Zeile im Log`);
      assert.match(zeilen[0], new RegExp(`\\b${status}\\b`), `die Logzeile nennt den Statuscode ${status}`);
      assertOhneGeheimnisse(zeilen[0], empfaenger);
    });
  });
}

test("Antwortet der Empfaenger mit unlesbaren Bytes statt HTTP, nennt die [telemetrie]-Zeile den Fehlercode HPE_ ohne Fehlertext", async (t) => {
  const empfaenger = await startRauschenderEmpfaenger();
  await mitTelemetrie(t, empfaenger, async ({ exportiere, telemetrieZeilen }) => {
    await exportiere();
    const zeilen = telemetrieZeilen();
    assert.equal(zeilen.length, 1, "ein Export ohne gueltige HTTP-Antwort erzeugt genau eine [telemetrie]-Zeile im Log");
    assert.match(zeilen[0], /\bHPE_[A-Z_]+\b/, "die Logzeile nennt den Fehlercode des HTTP-Parsers (HPE_…)");
    assert.doesNotMatch(zeilen[0], /parse error/i, "die Logzeile nennt den Text der Fehlermeldung nicht");
    assertOhneGeheimnisse(zeilen[0], empfaenger);
  });
});

test("Scheitert der Export an einem Fehler ohne Statuscode und ohne Fehlercode (Antwort ueber 4 MiB), nennt die [telemetrie]-Zeile den Fehlernamen Error ohne Fehlertext", async (t) => {
  const empfaenger = await startUebergrosserEmpfaenger();
  await mitTelemetrie(t, empfaenger, async ({ exportiere, telemetrieZeilen }) => {
    await exportiere();
    const zeilen = telemetrieZeilen();
    assert.equal(zeilen.length, 1, "ein Export mit zu grosser Antwort erzeugt genau eine [telemetrie]-Zeile im Log");
    assert.match(zeilen[0], /\(Error\)/, "ohne Statuscode und ohne Fehlercode nennt die Logzeile den Fehlernamen (Feld name)");
    assert.doesNotMatch(zeilen[0], /exceeded|size limit/i, "die Logzeile nennt den Text der Fehlermeldung nicht");
    assertOhneGeheimnisse(zeilen[0], empfaenger);
  });
});

test("Vertroestet der Empfaenger den Export mit 503 und Retry-After von einer Stunde, nennt die [telemetrie]-Zeile den Fehlernamen OTLPExporterError ohne Fehlertext", async (t) => {
  const empfaenger = await startVertroestenderEmpfaenger();
  await mitTelemetrie(t, empfaenger, async ({ exportiere, telemetrieZeilen }) => {
    await exportiere();
    const zeilen = telemetrieZeilen();
    assert.equal(zeilen.length, 1, "ein aufgegebener Export erzeugt genau eine [telemetrie]-Zeile im Log");
    assert.match(zeilen[0], /\(OTLPExporterError\)/, "ohne Statuscode und ohne Fehlercode nennt die Logzeile den Fehlernamen OTLPExporterError (Feld name)");
    assert.doesNotMatch(zeilen[0], /retryable status/i, "die Logzeile nennt den Text der Fehlermeldung nicht");
    assertOhneGeheimnisse(zeilen[0], empfaenger);
  });
});

test("Mehrere gescheiterte Exporte innerhalb einer Minute ergeben eine Zeile, nach 60 Sekunden kommt die naechste", async (t) => {
  const empfaenger = await startAblehnenderEmpfaenger(HTTP_NICHT_ANGEMELDET);
  await mitTelemetrie(t, empfaenger, async ({ exportiere, telemetrieZeilen }) => {
    for (let versuch = 0; versuch < EXPORTE_INNERHALB_EINER_MINUTE; versuch += 1) await exportiere();
    assert.equal(telemetrieZeilen().length, 1, "drei gescheiterte Exporte ohne vergangene Zeit ergeben nur eine [telemetrie]-Zeile");

    steuereTestUhr({ art: "vorstellen", ms: KNAPP_UNTER_EINER_MINUTE_MS });
    await exportiere();
    assert.equal(telemetrieZeilen().length, 1, "59 999 ms nach der letzten Zeile bleibt es bei einer [telemetrie]-Zeile");

    steuereTestUhr({ art: "vorstellen", ms: RESTLICHE_MILLISEKUNDE });
    await exportiere();
    const zeilen = telemetrieZeilen();
    assert.equal(zeilen.length, 2, "60 000 ms nach der letzten Zeile schreibt der naechste gescheiterte Export eine neue [telemetrie]-Zeile");
    assert.match(zeilen[1], /\b401\b/, "auch die zweite Zeile nennt den Statuscode 401");
  });
});

test("Ein gelungener Export schreibt keine [telemetrie]-Zeile", async (t) => {
  const empfaenger = await startAnnehmenderEmpfaenger();
  await mitTelemetrie(t, empfaenger, async ({ exportiere, telemetrieZeilen }) => {
    await exportiere();
    await exportiere();
    assert.deepEqual(telemetrieZeilen(), [], "ein angenommener Export erzeugt keine [telemetrie]-Zeile");
  });
});
