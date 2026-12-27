import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import { createGeteilterRateLimiter, createRateLimiter, sende429WennGesperrt } from "../../src/utils/middleware.ts";
import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";

const KENNUNG = /^[a-z0-9_]+$/;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_PAYLOAD_TOO_LARGE = 413;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVER_ERROR = 500;
const HTTP_SERVICE_UNAVAILABLE = 503;
const KOERPERGRENZE_BYTES = 100 * 1024;
const ZU_GROSSER_KOERPER = JSON.stringify({ objective: "x".repeat(KOERPERGRENZE_BYTES + 1) });
const KAPUTTES_JSON = '{"to": "+4917312345678",';
const KAPUTTE_PROZENTKODIERUNG = "%E0%A4%A";
const LOGIN_GRENZE = 10;
const RETRY_AFTER_DROSSEL_S = 7;
const MCP_ANFRAGE_ABGELEHNT = "The request was rejected. Please check the input and try again.";

const SERVER_FAELLE = [
  {
    ausloeser: "Identität ohne Mandant an /api/inbox/poll",
    pfad: "/api/inbox/poll",
    kopfzeilen: { "content-type": "application/json", "x-internal-identity": "unbekannt" },
    koerper: JSON.stringify({}),
    status: HTTP_FORBIDDEN,
    kennung: "no_tenant_linked",
  },
  {
    ausloeser: "negatives offset an /api/inbox/poll",
    pfad: "/api/inbox/poll",
    kopfzeilen: { "content-type": "application/json" },
    koerper: JSON.stringify({ include_seen: true, offset: -1 }),
    status: HTTP_BAD_REQUEST,
    kennung: "invalid_offset",
  },
  {
    ausloeser: "kaputtes JSON an /api/calls",
    pfad: "/api/calls",
    kopfzeilen: { "content-type": "application/json" },
    koerper: KAPUTTES_JSON,
    status: HTTP_BAD_REQUEST,
    kennung: "entity_parse_failed",
  },
  {
    ausloeser: "kaputtes JSON an /mcp",
    pfad: "/mcp",
    kopfzeilen: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    koerper: KAPUTTES_JSON,
    status: HTTP_BAD_REQUEST,
    kennung: "entity_parse_failed",
  },
  {
    ausloeser: "kaputtes JSON an /voice",
    pfad: "/voice/incoming",
    kopfzeilen: { "content-type": "application/json" },
    koerper: KAPUTTES_JSON,
    status: HTTP_BAD_REQUEST,
    kennung: "entity_parse_failed",
  },
  {
    ausloeser: "Körper über 100 kB an /api/calls",
    pfad: "/api/calls",
    kopfzeilen: { "content-type": "application/json" },
    koerper: ZU_GROSSER_KOERPER,
    status: HTTP_PAYLOAD_TOO_LARGE,
    kennung: "entity_too_large",
  },
  {
    ausloeser: "unbehandelter Fehler an /api/calls/:id",
    pfad: `/api/calls/call_x${KAPUTTE_PROZENTKODIERUNG}`,
    methode: "GET",
    status: HTTP_SERVER_ERROR,
    kennung: "internal_error",
  },
];

let srv;

before(async () => {
  srv = await starteHermesAufPglite({});
});

after(async () => {
  await srv?.stop();
});

for (const fall of SERVER_FAELLE) {
  test(`Gemeinsame Fehlerantwort: ${fall.ausloeser} ergibt ${String(fall.status)} ${fall.kennung}`, async () => {
    const res = await abrufMitFrist(`${srv.localUrl}${fall.pfad}`, {
      method: fall.methode ?? "POST",
      headers: fall.kopfzeilen,
      body: fall.koerper,
    });
    const text = await res.text();
    assert.equal(res.status, fall.status, `${fall.ausloeser}: Status wie heute, Körper ${text}`);
    assert.deepEqual(JSON.parse(text), { error: fall.kennung }, `${fall.ausloeser}: erwartet { error: "${fall.kennung}" }`);
    assert.match(JSON.parse(text).error, KENNUNG, `${fall.ausloeser}: error ist eine Kennung`);
  });
}

function antwortAttrappe() {
  const antwort = { status: null, kopfzeilen: {}, koerper: null };
  antwort.set = (name, wert) => {
    antwort.kopfzeilen[name.toLowerCase()] = wert;
    return antwort;
  };
  antwort.status = (status) => {
    antwort.statusCode = status;
    return antwort;
  };
  antwort.json = (koerper) => {
    antwort.koerper = koerper;
    return antwort;
  };
  return antwort;
}

test("Ratenbremse: die zweite Anfrage über der Grenze von 1 bekommt 429 too_many_requests mit Retry-After", () => {
  const bremse = createRateLimiter(1);
  const anfrage = { ip: "198.51.100.7" };
  let durchgelassen = 0;
  bremse(anfrage, antwortAttrappe(), () => {
    durchgelassen += 1;
  });
  const res = antwortAttrappe();
  bremse(anfrage, res, () => {
    durchgelassen += 1;
  });
  assert.equal(durchgelassen, 1, "nur die erste Anfrage läuft durch");
  assert.equal(res.statusCode, HTTP_TOO_MANY_REQUESTS);
  assert.match(res.kopfzeilen["retry-after"], /^\d+$/, "Retry-After bleibt gesetzt");
  assert.deepEqual(res.koerper, { error: "too_many_requests" }, "die Ratenbremse liefert die Kennung too_many_requests");
});

test("Ablehnungsdrossel an /mcp: gesperrt heißt 429 too_many_requests mit Retry-After", () => {
  const res = antwortAttrappe();
  const weiter = sende429WennGesperrt(res, { allowed: false, retryAfterS: RETRY_AFTER_DROSSEL_S });
  assert.equal(weiter, false);
  assert.equal(res.statusCode, HTTP_TOO_MANY_REQUESTS);
  assert.equal(res.kopfzeilen["retry-after"], String(RETRY_AFTER_DROSSEL_S));
  assert.deepEqual(res.koerper, { error: "too_many_requests" }, "die Drossel liefert die Kennung too_many_requests");
});

test("Login-Bremse an /auth: 11 Anmeldungen bei Grenze 10 ergeben 429 too_many_requests mit Retry-After", async () => {
  const bremse = createGeteilterRateLimiter({
    zaehlen: async () => ({ anzahl: LOGIN_GRENZE + 1, beginnMs: 0 }),
    limitPerMin: LOGIN_GRENZE,
  });
  const res = antwortAttrappe();
  let durchgelassen = false;
  await bremse({ ip: "198.51.100.8" }, res, () => {
    durchgelassen = true;
  });
  assert.equal(durchgelassen, false, "die Anfrage über der Grenze läuft nicht durch");
  assert.equal(res.statusCode, HTTP_TOO_MANY_REQUESTS);
  assert.equal(res.kopfzeilen["retry-after"], "1", "das abgelaufene Fenster ergibt Retry-After 1");
  assert.deepEqual(res.koerper, { error: "too_many_requests" }, "der 429 der Login-Bremse liefert too_many_requests");
});

test("Login-Bremse an /auth: fällt die gemeinsame Zählung aus, bleibt die Antwort 503 service unavailable mit Retry-After", async (t) => {
  t.mock.method(console, "error", () => {});
  const bremse = createGeteilterRateLimiter({
    zaehlen: async () => {
      throw new Error("zaehlung weg");
    },
    limitPerMin: LOGIN_GRENZE,
  });
  const res = antwortAttrappe();
  let durchgelassen = false;
  await bremse({ ip: "198.51.100.9" }, res, () => {
    durchgelassen = true;
  });
  assert.equal(durchgelassen, false);
  assert.equal(res.statusCode, HTTP_SERVICE_UNAVAILABLE);
  assert.match(res.kopfzeilen["retry-after"], /^\d+$/);
  assert.deepEqual(res.koerper, { error: "service unavailable" });
});

function werkzeuge() {
  const handlers = new Map();
  registerTools(
    {
      registerTool(name, _config, handler) {
        handlers.set(name, handler);
      },
      registerResource() {},
    },
    mitTexterzeugung({ identity: null, scopedTenant: null, consultAllowed: true, language: "de" }),
  );
  return handlers;
}

async function mitAntwortendemGateway(koerper, lauf) {
  const gateway = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(HTTP_BAD_REQUEST, { "content-type": "application/json" });
      res.end(JSON.stringify(koerper));
    });
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${String(gateway.address().port)}`;
  try {
    return await lauf(werkzeuge());
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    await new Promise((resolve) => gateway.close(resolve));
  }
}

const MCP_FAELLE = [
  {
    ausloeser: "400 invalid_offset",
    koerper: { error: "invalid_offset" },
    mcpText: "offset must be a whole number of 0 or more",
  },
  {
    ausloeser: "400 mit einem Satz statt einer Kennung",
    koerper: { error: "offset muss eine ganze Zahl ab 0 sein" },
    mcpText: MCP_ANFRAGE_ABGELEHNT,
  },
  {
    ausloeser: "400 mit einer Kennung ohne Eintrag",
    koerper: { error: "voellig_neue_kennung" },
    mcpText: MCP_ANFRAGE_ABGELEHNT,
  },
];

test("MCP check_inbox: ein 400 zeigt den Text der MCP-Tabelle oder request_rejected, nie den Satz oder die rohe Kennung", async () => {
  for (const fall of MCP_FAELLE) {
    await mitAntwortendemGateway(fall.koerper, async (handlers) => {
      const ergebnis = await handlers.get("check_inbox")({ include_seen: true });
      const text = ergebnis.content.map((teil) => teil.text).join("\n");
      assert.equal(ergebnis.isError, true, `${fall.ausloeser}: ${text}`);
      assert.equal(text, fall.mcpText, `${fall.ausloeser}: MCP zeigt "${fall.mcpText}"`);
    });
  }
});
