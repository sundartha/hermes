import { test } from "node:test";
import assert from "node:assert/strict";
import { DOMESTIC_TEST_NUMBER } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "./vorspann-fahrzeug.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { makeTelnyxSigner, vorspannUmgebung } from "../anrufe/el-bein-attrappe.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const TARGET_A = "+4915112340001";
const HTTP_OK = 200;
const HTTP_INTERNAL_ERROR = 500;
const EIN_DATENSATZ = 1;
const ZWEI_DATENSAETZE = 2;
const OBJECTIVE = "Termin vereinbaren";
const TTS_PFAD = "/v1/text-to-speech/";
const AUDIO_BYTES = 200_000;

const post = (url, to) =>
  abrufMitFrist(`${url}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to, objective: OBJECTIVE, opening_sentence: satzAusAuftrag(OBJECTIVE) }),
  });

test("Ist ein Anruf beendet, startet der nächste Auftrag an dieselbe Nummer einen neuen Anruf", async () => {
  const anbieter = await starteAttrappe((req, res) => {
    req.resume();
    if (!req.url.startsWith(TTS_PFAD)) return req.socket.destroy();
    res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    res.end(Buffer.alloc(AUDIO_BYTES, 1));
  });
  const srv = await starteHermesAufTestdatenbank({
    ownerNumber: DOMESTIC_TEST_NUMBER,
    env: {
      ...vorspannUmgebung({ attrappe: anbieter, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "s3" }),
      ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
      ALLOWED_COUNTRY_CODES: "*",
    },
  });
  try {
    const r1 = await post(srv.localUrl, TARGET_A);
    assert.equal(r1.status, HTTP_INTERNAL_ERROR, "Offline-Originate scheitert -> 500, Datensatz wird 'failed'");
    assert.equal((await srv.leseSpeicher()).calls.length, EIN_DATENSATZ, "der erste Datensatz entsteht");
    const [ersterAnruf] = (await srv.leseSpeicher()).calls;
    assert.equal(ersterAnruf.status, "failed", "der Offline-Originate beendet ihn sofort");

    const r2 = await post(srv.localUrl, TARGET_A);
    assert.equal(r2.status, HTTP_INTERNAL_ERROR);
    assert.equal((await srv.leseSpeicher()).calls.length, ZWEI_DATENSAETZE, "ein zweiter, eigener Datensatz entsteht");
  } finally {
    await srv.stop();
    await anbieter.close();
  }
});
