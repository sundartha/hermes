import assert from "node:assert/strict";
import { test } from "node:test";

import { TELNYX_TEST_OWNER_NUMBER, seedState, startServer, waitUntil } from "../helpers.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { serverUhrUmgebung, stelleServerUhrVor } from "../helpers/server-uhr.mjs";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { calleeVon, elVon, hebeAb, makeTelnyxSigner, neueAnrufNummer, vorspannUmgebung } from "./el-bein-attrappe.js";

const HTTP_OK = 200;
const WAHL_PFAD = "/v2/calls";
const TTS_PFAD = "/v1/text-to-speech/";
const AUDIO_BYTES = 200_000;
const EL_BEIN_ENDUNG = "-el";
const FRIST_MS = 8_000;
const MAX_DAUER_SPRUNG_MS = 1_900_000;
const GELD_SPRUNG_MS = 300_000;
const KOSTENDECKE_CENT = 1000;
const RESTBUDGET_CENT = 400;
const LAUFENDER_ANRUF_MS = (9 * 60 + 5) * 1000;

const BUDGET_ENV = Object.freeze({
  DEFAULT_TENANT_BUDGET_CENTS: String(KOSTENDECKE_CENT),
  VOICE_TARIFF_DOMESTIC_CENTS: "20",
  VOICE_TARIFF_DEFAULT_CENTS: "20",
  BUDGET_WATCHDOG_INTERVAL_MS: "200",
});

function laufenderAnrufSeed() {
  const beginn = new Date(Date.now() - LAUFENDER_ANRUF_MS).toISOString();
  const seed = seedState({
    calls: [
      {
        id: "call_wahl_laufend",
        direction: "outbound",
        status: "active",
        tenantId: BOOTSTRAP_TENANT_ID,
        from: TELNYX_TEST_OWNER_NUMBER.e164,
        to: "+4915112340002",
        goal: "Laufender Anruf",
        startedAt: beginn,
        answeredAt: beginn,
        maxDurationS: 1800,
      },
    ],
  });
  seed.usage = { [BOOTSTRAP_TENANT_ID]: { costCents: KOSTENDECKE_CENT - RESTBUDGET_CENT } };
  return seed;
}

async function anbieterMitHebel() {
  const anfragen = [];
  let freigeben = () => {};
  const frei = new Promise((fertig) => (freigeben = fertig));
  const attrappe = await starteAttrappe((req, res) => {
    let roh = "";
    req.on("data", (stueck) => (roh += stueck));
    req.on("end", async () => {
      const befehl = req.url === WAHL_PFAD ? JSON.parse(roh).command_id : "";
      anfragen.push({ pfad: req.url, befehl });
      if (req.url.startsWith(TTS_PFAD)) {
        res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
        return res.end(Buffer.alloc(AUDIO_BYTES, 1));
      }
      const elBein = befehl.endsWith(EL_BEIN_ENDUNG);
      if (befehl && !elBein) await frei;
      const callId = befehl.replace(/^vorspann-/, "").replace(/-el$/, "");
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { call_control_id: (elBein ? elVon : calleeVon)(callId), result: "ok" } }));
    });
  });
  const gewaehlt = (endung) => anfragen.some((a) => a.befehl.startsWith("vorspann-") && a.befehl.endsWith(endung));
  return {
    attrappe,
    freigeben,
    calleeGewaehlt: () => anfragen.some((a) => a.befehl.startsWith("vorspann-") && !a.befehl.endsWith(EL_BEIN_ENDUNG)),
    elGewaehlt: () => gewaehlt(EL_BEIN_ENDUNG),
    aufgelegt: (bein) => anfragen.filter((a) => a.pfad === `/v2/calls/${bein}/actions/hangup`).length,
  };
}

async function mitHaengenderWahl({ env, seed }, lauf) {
  const anbieter = await anbieterMitHebel();
  const signer = makeTelnyxSigner();
  const srv = await startServer({
    env: {
      ...vorspannUmgebung({ attrappe: anbieter.attrappe, signer, publicUrl: "https://agent.test", kennung: "6222" }),
      ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
      FRISTEN_TAKT_MS: "40",
      ...env,
    },
    seed,
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  try {
    const ziel = neueAnrufNummer(0);
    const antwort = abrufMitFrist(
      `${srv.localUrl}/api/calls`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to: ziel, objective: "Termin am Donnerstag vereinbaren" }) },
      { wartezeitMs: 2 * FRIST_MS },
    );
    await waitUntil(() => anbieter.calleeGewaehlt(), { timeoutMs: FRIST_MS });
    const callId = srv.readStore().calls.find((call) => call.to === ziel).id;
    assert.equal((await hebeAb(srv, signer, callId)).status, HTTP_OK);
    await waitUntil(() => anbieter.elGewaehlt(), { timeoutMs: FRIST_MS });
    await lauf({ srv, anbieter, callId });
    anbieter.freigeben();
    await antwort;
  } finally {
    anbieter.freigeben();
    await srv.stop();
    await anbieter.attrappe.close();
  }
}

const anrufIn = (srv, callId) => srv.readStore().calls.find((call) => call.id === callId);

async function beendetVorAntwortDerWahl({ srv, anbieter, callId }, grund) {
  await waitUntil(() => anrufIn(srv, callId)?.status === "completed", { timeoutMs: FRIST_MS });
  assert.equal(anrufIn(srv, callId).failureReason, grund);
  await waitUntil(() => anbieter.aufgelegt(elVon(callId)) === 1, { timeoutMs: FRIST_MS });
  assert.equal(anbieter.aufgelegt(calleeVon(callId)), 0);
  anbieter.freigeben();
  await waitUntil(() => anbieter.aufgelegt(calleeVon(callId)) === 1, { timeoutMs: FRIST_MS });
  assert.equal(anbieter.aufgelegt(elVon(callId)), 1);
  assert.equal(anrufIn(srv, callId).status, "completed");
  assert.equal(anrufIn(srv, callId).failureReason, grund);
}

test("6222 AK2: endet die Max-Dauer den Anruf, waehrend die Antwort der Anbieter-Wahl aussteht, ist das EL-Bein sofort und das Callee-Bein nach der Antwort aufgelegt", async () => {
  await mitHaengenderWahl({ env: serverUhrUmgebung(MAX_DAUER_SPRUNG_MS) }, async (lauf) => {
    stelleServerUhrVor(lauf.srv);
    await beendetVorAntwortDerWahl(lauf, "max-duration-cap");
  });
});

test("6222 AK1: endet die Geld-Wache den Anruf mit budget-exhausted, waehrend die Antwort der Anbieter-Wahl aussteht, ist das EL-Bein sofort und das Callee-Bein nach der Antwort aufgelegt", async () => {
  await mitHaengenderWahl({ env: { ...BUDGET_ENV, ...serverUhrUmgebung(GELD_SPRUNG_MS) }, seed: laufenderAnrufSeed() }, async (lauf) => {
    stelleServerUhrVor(lauf.srv);
    await beendetVorAntwortDerWahl(lauf, "budget-exhausted");
  });
});
