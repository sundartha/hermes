import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { mock, test } from "node:test";

import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";

const BENUTZER = "987654";
const HTTP_OK = 200;
const HTTP_NICHT_VERFUEGBAR = 503;
const EINE_STUNDE_S = "3600";
const ANTWORTTEXT_DES_EMPFAENGERS = "antwort-des-empfaengers-darf-nicht-ins-log";
const UNLESBARER_TEXT = "kein-http-sondern-rauschen";
const UEBERGROSSE_ANTWORT_BYTES = 4 * 1024 * 1024 + 1;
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

async function startHttpEmpfaenger({ status = HTTP_OK, kopf = {}, text = "{}" } = {}) {
  let angekommen = 0;
  const server = http.createServer((req, res) => {
    angekommen += 1;
    req.resume();
    req.on("end", () => {
      res.on("error", () => {});
      res.writeHead(status, { "content-type": "application/json", ...kopf }).end(text);
    });
  });
  server.on("clientError", () => {});
  return { ...(await lauscheAufLoopback(server)), angekommen: () => angekommen };
}

async function startRauschenderEmpfaenger() {
  let angekommen = 0;
  const verbindungen = new Set();
  const server = net.createServer((verbindung) => {
    angekommen += 1;
    verbindungen.add(verbindung);
    verbindung.on("close", () => verbindungen.delete(verbindung));
    verbindung.on("error", () => {});
    verbindung.end(`${UNLESBARER_TEXT}\r\n\r\n`);
  });
  const empfaenger = await lauscheAufLoopback(server);
  const stop = () => {
    for (const verbindung of verbindungen) verbindung.destroy();
    return empfaenger.stop();
  };
  return { ...empfaenger, stop, angekommen: () => angekommen };
}

function schneideKonsoleMit(t) {
  const zeilen = [];
  for (const kanal of KONSOLEN_KANAELE) {
    const attrappe = mock.method(console, kanal, (...teile) => {
      zeilen.push(teile.map(String).join(" "));
    });
    t.after(() => attrappe.mock.restore());
  }
  return zeilen;
}

async function mitTelemetrie(t, empfaenger, lauf) {
  t.after(() => empfaenger.stop());
  const ausgaben = schneideKonsoleMit(t);
  const telemetrieZeilen = () => ausgaben.filter((zeile) => zeile.includes(PRAEFIX));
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
    return await lauf({ exportiere, ausgaben, telemetrieZeilen });
  } finally {
    await telemetrie.stoppe();
  }
}

const SCHEITERNDE_EXPORTE = [
  { lage: "lehnt der Empfänger mit HTTP 401 ab", starte: () => startHttpEmpfaenger({ status: 401, text: ANTWORTTEXT_DES_EMPFAENGERS }), antworttext: ANTWORTTEXT_DES_EMPFAENGERS },
  { lage: "lehnt der Empfänger mit HTTP 404 ab", starte: () => startHttpEmpfaenger({ status: 404, text: ANTWORTTEXT_DES_EMPFAENGERS }), antworttext: ANTWORTTEXT_DES_EMPFAENGERS },
  { lage: "antwortet der Empfänger mit unlesbaren Bytes statt HTTP", starte: startRauschenderEmpfaenger, antworttext: UNLESBARER_TEXT },
  { lage: "ist die Antwort des Empfängers größer als 4 MiB", starte: () => startHttpEmpfaenger({ text: "x".repeat(UEBERGROSSE_ANTWORT_BYTES) }), antworttext: "xxxxxxxx" },
  {
    lage: "vertröstet der Empfänger mit HTTP 503 um eine Stunde",
    starte: () => startHttpEmpfaenger({ status: HTTP_NICHT_VERFUEGBAR, kopf: { "retry-after": EINE_STUNDE_S }, text: ANTWORTTEXT_DES_EMPFAENGERS }),
    antworttext: ANTWORTTEXT_DES_EMPFAENGERS,
  },
];

for (const { lage, starte, antworttext } of SCHEITERNDE_EXPORTE) {
  test(`Messwerte: ${lage}, läuft Hermes weiter und verrät im Log weder Adresse noch Zugangsdaten noch Antworttext`, async (t) => {
    const empfaenger = await starte();
    await mitTelemetrie(t, empfaenger, async ({ exportiere, ausgaben }) => {
      await assert.doesNotReject(exportiere());
      assert.ok(empfaenger.angekommen() >= 1, "Testaufbau: der Export kam beim Empfänger an");
      const geheim = {
        Host: "127.0.0.1",
        Port: empfaenger.port,
        Benutzer: BENUTZER,
        Token: TOKEN,
        "Authorization-Kopf": Buffer.from(`${BENUTZER}:${TOKEN}`).toString("base64"),
        Antworttext: antworttext,
      };
      const verraten = Object.keys(geheim).filter((name) => ausgaben.join("\n").includes(geheim[name]));
      assert.deepEqual(verraten, [], ausgaben.join("\n").slice(0, 2_000));
    });
  });
}

test("Ein gelungener Export schreibt keine [telemetrie]-Zeile", async (t) => {
  const empfaenger = await startHttpEmpfaenger();
  await mitTelemetrie(t, empfaenger, async ({ exportiere, telemetrieZeilen }) => {
    await exportiere();
    await exportiere();
    assert.deepEqual(telemetrieZeilen(), [], "ein angenommener Export erzeugt keine [telemetrie]-Zeile");
  });
});
