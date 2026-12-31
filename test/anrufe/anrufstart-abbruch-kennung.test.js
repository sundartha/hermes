import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { makeTelnyxSigner, vorspannUmgebung } from "./el-bein-attrappe.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;
const HTTP_CONFLICT = 409;
const HTTP_SERVER_ERROR = 500;
const HTTP_BAD_GATEWAY = 502;
const HTTP_SERVICE_UNAVAILABLE = 503;
const KENNUNG = /^[a-z0-9_]+$/;
const TTS_PFAD = "/v1/text-to-speech/";
const AUDIO_BYTES = 200_000;
const TELNYX_NR = "+13125550100";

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
      PRECALL_BRIEFING_ENABLED: "false",
    },
    ownerNumber: { e164: TELNYX_NR, provider: "telnyx", providerAgentPhoneNumberId: "phnum_akk" },
    seed: seedState({
      tenants: [
        { id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas" },
      ],
    }),
  });
});

after(async () => {
  await srv.stop();
  await anbieter.close();
});

async function postJson(pfad, koerper) {
  const res = await abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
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
