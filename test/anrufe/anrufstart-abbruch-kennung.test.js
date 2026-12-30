import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import { registerTools } from "../../src/mcp/mcp-tools.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";
import { seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { makeTelnyxSigner, vorspannUmgebung } from "./el-bein-attrappe.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;
const HTTP_SERVER_ERROR = 500;
const HTTP_BAD_GATEWAY = 502;
const HTTP_SERVICE_UNAVAILABLE = 503;
const KENNUNG = /^[a-z0-9_]+$/;
const TTS_PFAD = "/v1/text-to-speech/";
const AUDIO_BYTES = 200_000;
const TELNYX_NR = "+13125550100";
const ANRUF_MIT_RUECKFRAGE = "call_kennung_rueckfrage";
const ANRUF_OHNE_RUECKFRAGE = "call_kennung_ohne_rueckfrage";
const MANDANT_OHNE_RUECKFRAGE = "mandant-ohne-rueckfrage";
const MCP_ANFRAGE_ABGELEHNT = "The request was rejected. Please check the input and try again.";

const ANBIETER = Object.freeze({
  ohneAudio: "ohneAudio",
  lehntAb: "lehntAb",
  bricht: "bricht",
});

let anbieterVerhalten = ANBIETER.ohneAudio;
let zielZaehler = 0;
const neuesZiel = () => {
  zielZaehler += 1;
  return `+491731234${String(zielZaehler).padStart(4, "0")}`;
};

const ANRUFSTART_FAELLE = [
  {
    ausloeser: "Sprachausgabe liefert kein Audio, der Anruf wird vor dem Waehlen abgebrochen",
    anbieter: ANBIETER.ohneAudio,
    status: HTTP_CONFLICT,
    erwartet: (koerper) => ({ error: "call_aborted_before_dial", callId: koerper.callId, grund: "tts_unplausibel" }),
  },
  {
    ausloeser: "Anbieter lehnt den Start mit 503 ab",
    anbieter: ANBIETER.lehntAb,
    status: HTTP_BAD_GATEWAY,
    erwartet: () => ({ error: "provider_rejected", providerStatus: HTTP_SERVICE_UNAVAILABLE }),
  },
  {
    ausloeser: "Verbindung zum Anbieter bricht ohne Status ab",
    anbieter: ANBIETER.bricht,
    status: HTTP_SERVER_ERROR,
    erwartet: () => ({ error: "call_start_failed" }),
  },
];

const RUECKFRAGE_FAELLE = [
  {
    ausloeser: "Rueckfrage fuer den Mandanten nicht freigegeben",
    anruf: ANRUF_OHNE_RUECKFRAGE,
    mandant: MANDANT_OHNE_RUECKFRAGE,
    koerper: { event_id: "c0", answers: ["a"] },
    status: HTTP_FORBIDDEN,
    kennung: "consult_not_enabled",
  },
  {
    ausloeser: "event_id ist eine Zahl",
    koerper: { event_id: 7, answers: ["a"] },
    status: HTTP_BAD_REQUEST,
    kennung: "invalid_event_id",
  },
  {
    ausloeser: "status ist unbekannt",
    koerper: { event_id: "c0", answers: ["a"], status: "fertig" },
    status: HTTP_BAD_REQUEST,
    kennung: "invalid_status",
  },
  {
    ausloeser: "answers fehlt",
    koerper: { event_id: "c0" },
    status: HTTP_BAD_REQUEST,
    kennung: "answers_required",
  },
  {
    ausloeser: "answers ist leer",
    koerper: { event_id: "c0", answers: [] },
    status: HTTP_BAD_REQUEST,
    kennung: "answers_required",
  },
];

const MCP_RUECKFRAGE_TEXTE = [
  { kennung: "invalid_event_id", mcpText: "event_id is invalid" },
  { kennung: "invalid_status", mcpText: "status is invalid" },
  { kennung: "answers_required", mcpText: "answers is required" },
];

function anbieterAntwort(req, res) {
  req.resume();
  if (req.url.startsWith(TTS_PFAD) && anbieterVerhalten !== ANBIETER.ohneAudio) {
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return res.end(Buffer.alloc(AUDIO_BYTES, 1));
  }
  if (anbieterVerhalten === ANBIETER.bricht) return req.socket.destroy();
  if (anbieterVerhalten === ANBIETER.lehntAb) {
    res.writeHead(HTTP_SERVICE_UNAVAILABLE, { "content-type": "application/json" });
    return res.end(JSON.stringify({ errors: [{ detail: "nicht verfuegbar" }] }));
  }
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  return res.end(JSON.stringify({ sid: "tnx_kennung" }));
}

let anbieter;
let srv;

before(async () => {
  anbieter = await starteAttrappe(anbieterAntwort);
  srv = await starteHermesAufTestdatenbank({
    env: {
      ...vorspannUmgebung({ attrappe: anbieter, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "akk" }),
      ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
      TELNYX_NUMBER: TELNYX_NR,
      CONSULT_ENABLED: "true",
      ASSISTANT_CONTEXT_ENABLED: "true",
      PRECALL_BRIEFING_ENABLED: "false",
    },
    ownerNumber: { e164: TELNYX_NR, provider: "telnyx", providerAgentPhoneNumberId: "phnum_akk" },
    seed: seedState({
      calls: [
        seedCall({ id: ANRUF_MIT_RUECKFRAGE, status: "completed", endedAt: "2026-12-01T10:00:00.000Z" }),
        seedCall({
          id: ANRUF_OHNE_RUECKFRAGE,
          status: "completed",
          endedAt: "2026-12-01T10:00:00.000Z",
          tenantId: MANDANT_OHNE_RUECKFRAGE,
        }),
      ],
      tenants: [
        { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas" },
        { id: MANDANT_OHNE_RUECKFRAGE, status: "active", ownerName: "Mara" },
      ],
      profiles: {
        [BOOTSTRAP_TENANT_ID]: { allowConsult: true },
        [MANDANT_OHNE_RUECKFRAGE]: { allowConsult: false },
      },
    }),
  });
});

after(async () => {
  await srv.stop();
  await anbieter.close();
});

async function postJson(pfad, koerper, kopfzeilen = {}) {
  const res = await abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...kopfzeilen },
    body: JSON.stringify(koerper),
  });
  return { status: res.status, body: await res.json() };
}

test("POST /api/calls: Abbruch vor dem Waehlen und Startfehler antworten mit Kennung statt Satz", async () => {
  for (const fall of ANRUFSTART_FAELLE) {
    anbieterVerhalten = fall.anbieter;
    const ziel = neuesZiel();
    const antwort = await postJson("/api/calls", {
      to: ziel,
      objective: "Termin vereinbaren",
      opening_sentence: "Es geht um Folgendes: Termin vereinbaren.",
    });
    assert.equal(antwort.status, fall.status, `${fall.ausloeser}: ${JSON.stringify(antwort.body)}`);
    assert.match(antwort.body.error, KENNUNG, `${fall.ausloeser}: error ist eine Kennung, kein Satz`);
    assert.deepEqual(antwort.body, fall.erwartet(antwort.body), `${fall.ausloeser}: Körper mit Kennung ${fall.erwartet(antwort.body).error}`);
  }
});

test("POST /api/calls/:id/consult/answer: Freigabe, event_id, status und fehlende answers antworten mit Kennung", async () => {
  for (const fall of RUECKFRAGE_FAELLE) {
    const kopfzeilen = fall.mandant ? { "x-internal-identity": "alice", "x-internal-tenant": fall.mandant } : {};
    const antwort = await postJson(
      `/api/calls/${fall.anruf ?? ANRUF_MIT_RUECKFRAGE}/consult/answer`,
      fall.koerper,
      kopfzeilen,
    );
    assert.equal(antwort.status, fall.status, `${fall.ausloeser}: ${JSON.stringify(antwort.body)}`);
    assert.deepEqual(antwort.body, { error: fall.kennung }, `${fall.ausloeser}: erwartet { error: "${fall.kennung}" }`);
  }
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

test("MCP: die 400-Kennungen der Rueckfrage-Antwort zeigen den englischen Satz aus der MCP-Tabelle, nie die rohe Kennung", async () => {
  for (const fall of MCP_RUECKFRAGE_TEXTE) {
    await mitAntwortendemGateway({ error: fall.kennung }, async (handlers) => {
      const ergebnis = await handlers.get("place_call")({
        to: "+4917312349999",
        objective: "Termin vereinbaren",
        opening_sentence: "Es geht um Folgendes: Termin vereinbaren.",
        language: "de",
      });
      const text = ergebnis.content.map((teil) => teil.text).join("\n");
      assert.equal(ergebnis.isError, true, `${fall.kennung}: ${text}`);
      assert.notEqual(text, MCP_ANFRAGE_ABGELEHNT, `${fall.kennung}: hat einen eigenen Eintrag in der MCP-Tabelle`);
      assert.equal(text, fall.mcpText, `${fall.kennung}: MCP zeigt "${fall.mcpText}"`);
    });
  }
});
