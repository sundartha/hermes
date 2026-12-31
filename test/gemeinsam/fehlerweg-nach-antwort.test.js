import assert from "node:assert/strict";
import http from "node:http";
import anfrageMitFrist from "./anfrage-mit-frist.mjs";
import { test } from "node:test";
import { errorHandler } from "../../src/utils/middleware.ts";
import { fehlerausgabeVon } from "./fehlerausgabe.js";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const HTTP_SERVER_ERROR = 500;

function antwort({ headersSent, writableEnded }) {
  return {
    headersSent,
    writableEnded,
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

const ZUSTAENDE = [
  {
    name: "Ist die Antwort vollständig gesendet, schickt ein späterer Fehler nichts mehr",
    headersSent: true,
    writableEnded: true,
    weitergereicht: false,
    status: null,
  },
  {
    name: "Ist die Antwort erst teilweise gesendet, geht der Fehler an Express, das die Verbindung schließt",
    headersSent: true,
    writableEnded: false,
    weitergereicht: true,
    status: null,
  },
  {
    name: "Ist noch nichts gesendet, bekommt der Aufrufer 500 und internal_error",
    headersSent: false,
    writableEnded: false,
    weitergereicht: false,
    status: HTTP_SERVER_ERROR,
  },
];

for (const zustand of ZUSTAENDE) {
  test(zustand.name, () => {
    const res = antwort(zustand);
    const fehler = new Error("nacharbeit kaputt");
    let weitergereicht = null;
    fehlerausgabeVon(() =>
      errorHandler(fehler, {}, res, (e) => {
        weitergereicht = e;
      }),
    );
    assert.equal(weitergereicht, zustand.weitergereicht ? fehler : null);
    assert.equal(res.statusCode, zustand.status);
    assert.deepEqual(res.body, zustand.status ? { error: "internal_error" } : null);
  });
}

const urlOptionen = (url) => {
  const ziel = new URL(url);
  return { hostname: ziel.hostname, port: ziel.port, path: ziel.pathname + ziel.search };
};

function anfrage(agent, url) {
  return new Promise((resolve, reject) => {
    const req = anfrageMitFrist({ ...urlOptionen(url), method: "POST", agent }, (res) => {
      const socket = res.socket;
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode, socket }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("Scheitert die Nacharbeit zu /voice/status erst nach dem 200, bleibt die Verbindung des Anbieters offen und nimmt die nächste Meldung an", { timeout: ZEITGRENZE_MS }, async () => {
  const srv = await starteHermesAufTestdatenbank({
    seed: seedState({
      calls: [seedCall({ id: "st_alt", provider: "altanbieter", status: "active" })],
    }),
  });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const url = `${srv.localUrl}/voice/status?callId=st_alt`;
    const erste = await anfrage(agent, url);
    assert.equal(erste.status, HTTP_OK);
    await srv.hintergrund.abwarten();
    const zweite = await anfrage(agent, url);
    assert.equal(zweite.status, HTTP_OK);
    assert.ok(zweite.socket === erste.socket, "die zweite Meldung kommt über dieselbe Verbindung an");
  } finally {
    agent.destroy();
    await srv.stop();
  }
});
