import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { TELNYX_TEST_OWNER_NUMBER } from "../helpers.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { calleeVon, elVon, hebeAb, makeTelnyxSigner, neueAnrufNummer, vorspannUmgebung } from "./el-bein-attrappe.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { uhrAnhalten } from "../helpers/test-uhr.js";

const HTTP_OK = 200;
const WAHL_PFAD = "/v2/calls";
const TTS_PFAD = "/v1/text-to-speech/";
const AUDIO_BYTES = 200_000;
const EL_BEIN_ENDUNG = "-el";
const ZEITGRENZE_MS = 120_000;

async function anbieterMitHebel() {
  const anfragen = [];
  const ereignisse = new EventEmitter();
  let freigeben = () => {};
  const frei = new Promise((fertig) => (freigeben = fertig));
  const attrappe = await starteAttrappe((req, res) => {
    let roh = "";
    req.on("data", (stueck) => (roh += stueck));
    req.on("end", async () => {
      const befehl = req.url === WAHL_PFAD ? JSON.parse(roh).command_id : "";
      anfragen.push({ pfad: req.url, befehl });
      ereignisse.emit("aenderung");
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
    ereignisse,
    freigeben,
    calleeGewaehlt: () => anfragen.some((a) => a.befehl.startsWith("vorspann-") && !a.befehl.endsWith(EL_BEIN_ENDUNG)),
    elGewaehlt: () => gewaehlt(EL_BEIN_ENDUNG),
    aufgelegt: (bein) => anfragen.filter((a) => a.pfad === `/v2/calls/${bein}/actions/hangup`).length,
  };
}

async function mitHaengenderWahl(t, lauf) {
  const anbieter = await anbieterMitHebel();
  const signer = makeTelnyxSigner();
  const srv = await starteHermesAufPglite({
    env: {
      ...vorspannUmgebung({ attrappe: anbieter.attrappe, signer, publicUrl: "https://agent.test", kennung: "6222" }),
      ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
      FRISTEN_TAKT_MS: "40",
    },
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  try {
    await uhrAnhalten(srv);
    const ziel = neueAnrufNummer(0);
    const antwort = abrufMitFrist(
      `${srv.localUrl}/api/calls`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to: ziel, objective: "Termin am Donnerstag vereinbaren", opening_sentence: satzAusAuftrag("Termin am Donnerstag vereinbaren") }) },
      { wartezeitMs: ZEITGRENZE_MS },
    );
    const warteAuf = (bedingung) => srv.warteBis(t, bedingung, [anbieter.ereignisse]);
    await warteAuf(() => anbieter.calleeGewaehlt());
    const { calls } = await srv.leseSpeicher();
    const callId = calls.find((call) => call.to === ziel).id;
    assert.equal((await hebeAb(srv, signer, callId)).status, HTTP_OK);
    await warteAuf(() => anbieter.elGewaehlt());
    await lauf({ srv, anbieter, callId, warteAuf });
    anbieter.freigeben();
    await antwort;
  } finally {
    anbieter.freigeben();
    await srv.stop();
    await anbieter.attrappe.close();
  }
}

const anrufIn = (stand, callId) => stand.calls.find((call) => call.id === callId);
const aktuellerAnruf = async (srv, callId) => anrufIn(await srv.leseSpeicher(), callId);

async function abbruchVorAntwortDerWahl({ srv, anbieter, callId, warteAuf }) {
  const abbruch = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST" }, { wartezeitMs: ZEITGRENZE_MS });
  assert.equal(abbruch.status, HTTP_OK);
  await abbruch.text();
  const stand = await warteAuf(async () => {
    const aktuell = await srv.leseSpeicher();
    return anrufIn(aktuell, callId)?.status === "cancelled" && aktuell;
  });
  assert.equal(anrufIn(stand, callId).failureReason, null);
  await warteAuf(() => anbieter.aufgelegt(elVon(callId)) === 1);
  assert.equal(anbieter.aufgelegt(calleeVon(callId)), 0, "solange die Antwort auf den Waehlbefehl aussteht, kennt Hermes das Bein des Angerufenen noch nicht");
  anbieter.freigeben();
  await warteAuf(() => anbieter.aufgelegt(calleeVon(callId)) === 1);
  assert.equal(anbieter.aufgelegt(elVon(callId)), 1, "das ElevenLabs-Bein wird nicht ein zweites Mal aufgelegt");
  const anruf = await aktuellerAnruf(srv, callId);
  assert.equal(anruf.status, "cancelled", "die spaete Antwort auf den Waehlbefehl aendert den Endstatus nicht");
  assert.equal(anruf.failureReason, null);
}

test("6222 AK2: wird der Anruf abgebrochen, waehrend die Antwort der Anbieter-Wahl aussteht, ist das EL-Bein sofort und das Callee-Bein nach der Antwort genau einmal aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHaengenderWahl(t, abbruchVorAntwortDerWahl);
});
