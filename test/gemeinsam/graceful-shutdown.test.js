import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import test from "node:test";
import express from "express";
import { makeGracefulShutdown } from "../../src/abschalten.ts";
import { makeAbschaltweiche } from "../../src/abschaltweiche.ts";

function fakeHttpServer() {
  return { close: (cb) => cb(), closeIdleConnections() {} };
}
const FAKE_CONFIG = { server: { shutdownDrainTimeoutMs: 10000 } };

test("Scheitert beim Abschalten ein Schreibvorgang, endet Hermes genau einmal mit 1", async () => {
  const exits = [];
  const shutdown = makeGracefulShutdown({
    httpServer: fakeHttpServer(),
    store: {
      schreibvorgaengeAbwarten: async (bis) => {
        await bis;
        throw new Error("DB weg (Test)");
      },
    },
    config: FAKE_CONFIG,
    exit: (c) => exits.push(c),
    log: () => {},
    logError: () => {},
  });
  await shutdown("SIGTERM");
  assert.deepEqual(exits, [1]);
});

const TEILFRIST_VON_FAKE_CONFIG_MS = 8000;

function stoppMitEinerAnfrage(antwort) {
  let meldeAnfrage;
  const schritte = [];
  const beendet = [];
  const stoppen = makeGracefulShutdown({
    httpServer: {
      on: (_ereignis, behandeln) => (meldeAnfrage = behandeln),
      close: () => schritte.push("close"),
      closeIdleConnections: () => {},
      closeAllConnections: () => schritte.push("closeAll"),
    },
    store: { schreibvorgaengeAbwarten: (bis) => bis },
    config: FAKE_CONFIG,
    exit: (code) => beendet.push(code),
    log: () => {},
    logError: () => {},
  });
  meldeAnfrage({}, antwort);
  return { stoppen, schritte, beendet };
}

test("eine beim Zaehlen schon beendete Antwort laesst den Stopp nicht auf die Teilfrist warten", async () => {
  const { stoppen, schritte, beendet } = stoppMitEinerAnfrage({ writableEnded: true, once: () => {} });
  await stoppen("SIGTERM");
  assert.deepEqual(schritte, ["close"]);
  assert.deepEqual(beendet, [0]);
});

test("laeuft die Teilfrist ab, bricht der Stopp offene Verbindungen nach dem Schliessen der Annahme ab", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { stoppen, schritte, beendet } = stoppMitEinerAnfrage({ writableEnded: false, once: () => {} });
  const fertig = stoppen("SIGTERM");
  t.mock.timers.tick(TEILFRIST_VON_FAKE_CONFIG_MS);
  await fertig;
  assert.deepEqual(schritte, ["close", "closeAll"]);
  assert.deepEqual(beendet, [0]);
});

async function starteServerMitOffenerRoute(t) {
  const abschaltweiche = makeAbschaltweiche();
  const offeneAnfrage = Promise.withResolvers();
  const warteschlange = Promise.withResolvers();
  const app = express();
  app.use(abschaltweiche.middleware);
  app.get("/offen", (_req, res) => offeneAnfrage.resolve(res));
  const httpServer = http.createServer(app);
  const stoppen = makeGracefulShutdown({
    httpServer,
    store: { schreibvorgaengeAbwarten: (bis) => bis },
    config: FAKE_CONFIG,
    stopQueue: () => warteschlange.promise,
    abschaltweiche,
    exit: () => {},
    log: () => {},
    logError: () => {},
  });
  httpServer.listen(0, "127.0.0.1");
  await once(httpServer, "listening");
  t.after(() => {
    httpServer.close();
    httpServer.closeAllConnections();
  });
  return {
    port: httpServer.address().port,
    stoppen,
    offeneAnfrage: offeneAnfrage.promise,
    warteschlangeGestoppt: () => warteschlange.resolve(true),
  };
}

async function sendeAnfrageOhneAbschluss(port) {
  const verbindung = net.connect(port, "127.0.0.1");
  const empfangen = [];
  verbindung.on("data", (stueck) => empfangen.push(stueck));
  verbindung.on("error", () => {});
  const getrennt = new Promise((fertig) => verbindung.once("close", fertig));
  await once(verbindung, "connect");
  const kopf = "GET /spaet HTTP/1.1\r\nHost: hermes.test\r\nX-Forwarded-For: 203.0.113.7\r\nConnection: close\r\n";
  await new Promise((gesendet) => verbindung.write(kopf, gesendet));
  return {
    sendeAbschluss: () => verbindung.write("\r\n"),
    antwort: () => getrennt.then(() => Buffer.concat(empfangen).toString()),
  };
}

test("Wird beim Abschalten die letzte offene Anfrage rechtzeitig fertig, bekommt ein Kunde, der seine Anfrage erst danach zu Ende sendet, 503 mit Retry-After statt einer getrennten Verbindung", { timeout: 10_000 }, async (t) => {
  const { port, stoppen, offeneAnfrage, warteschlangeGestoppt } = await starteServerMitOffenerRoute(t);
  const spaeterKunde = await sendeAnfrageOhneAbschluss(port);
  const ersterKunde = fetch(`http://127.0.0.1:${port}/offen`).then((antwort) => antwort.text());
  const offeneAntwort = await offeneAnfrage;

  const gestoppt = stoppen("SIGTERM");
  const abgeschlossen = once(offeneAntwort, "close");
  offeneAntwort.end("fertig");
  await abgeschlossen;
  await new Promise((weiter) => setImmediate(weiter));
  spaeterKunde.sendeAbschluss();
  const [statuszeile, ...kopfzeilen] = (await spaeterKunde.antwort()).split("\r\n");
  warteschlangeGestoppt();
  await gestoppt;

  assert.equal(await ersterKunde, "fertig");
  assert.equal(statuszeile, "HTTP/1.1 503 Service Unavailable");
  assert.equal(
    kopfzeilen.find((zeile) => zeile.startsWith("Retry-After:")),
    "Retry-After: 5",
  );
});
