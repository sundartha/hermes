import assert from "node:assert/strict";
import test from "node:test";

import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { calleeVon, makeTelnyxSigner, vorspannUmgebung } from "./el-bein-attrappe.js";
import { starteAttrappe } from "./attrappen-server.js";

const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const HTTP_BAD_GATEWAY = 502;
const ZEITGRENZE_MS = 120_000;
const WAHL_PFAD = "/v2/calls";
const TTS_PFAD = "/v1/text-to-speech/";
const KUNDEN = 4;
const LAUFENDE_ANRUFE = 3;
const ANRUFE_PRO_KUNDE = 2;
const AUDIO_BYTES = 200_000;

const kundeVon = (index) => `t_su_${index}`;
const zielVon = (nummer) => `+1202555${String(6000 + nummer).padStart(4, "0")}`;

function seedKunden(anzahl) {
  const indizes = Array.from({ length: anzahl }, (_, index) => index);
  return seedState({
    tenants: indizes.map((index) => ({
      id: kundeVon(index),
      status: "active",
      kycLevel: "card",
      ownerName: "Eve Example",
      country: "US",
      ...kontingentSaat(),
    })),
    numbers: indizes.map((index) => ({
      id: `num_su_${index}`,
      e164: `+1202555${String(3000 + index).padStart(4, "0")}`,
      tenantId: kundeVon(index),
      provider: "telnyx",
      status: "active",
      providerNumberId: null,
      providerAgentPhoneNumberId: `phnum_su_${index}`,
    })),
    profiles: Object.fromEntries(indizes.map((index) => [kundeVon(index), { maxCallsPerHour: 100 }])),
  });
}

function starteAnbieter({ scheiterndeWahl }) {
  let wahlen = 0;
  return starteAttrappe((req, res) => {
    req.resume();
    req.on("end", () => {
      if (req.url.startsWith(TTS_PFAD)) {
        res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
        return res.end(Buffer.alloc(AUDIO_BYTES, 1));
      }
      if (!req.url.startsWith(WAHL_PFAD)) {
        res.writeHead(HTTP_OK, { "content-type": "application/json" });
        return res.end(JSON.stringify({ data: { result: "ok" } }));
      }
      wahlen += 1;
      if (wahlen === scheiterndeWahl) {
        res.writeHead(HTTP_FEHLER);
        return res.end();
      }
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { call_control_id: calleeVon(`su_${wahlen}`), result: "ok" } }));
    });
  });
}

async function rufeAn(srv, { kunde, nummer }) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Tenant": kundeVon(kunde) },
    body: JSON.stringify({
      to: zielVon(nummer),
      objective: "Tisch reservieren (Startfehler)",
      opening_sentence: "Es geht um Folgendes: Tisch reservieren (Startfehler).",
    }),
  });
  return { status: res.status, body: await res.json() };
}

test("Beantwortet der Anbieter die Wahl mit HTTP 500, erfährt der Kunde es, der Anruf endet, und seine Leitung ist sofort für den nächsten Anruf frei", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anbieter = await starteAnbieter({ scheiterndeWahl: LAUFENDE_ANRUFE + 1 });
  t.after(() => anbieter.close());
  const srv = await starteHermesAufTestdatenbank({
    env: {
      ...vorspannUmgebung({ attrappe: anbieter, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "su" }),
      ...vorspannMandantenUmgebung(Array.from({ length: KUNDEN }, (_, index) => kundeVon(index))),
    },
    seed: seedKunden(KUNDEN),
  });
  t.after(() => srv.stop());
  for (let nummer = 0; nummer < LAUFENDE_ANRUFE; nummer += 1)
    assert.equal((await rufeAn(srv, { kunde: Math.floor(nummer / ANRUFE_PRO_KUNDE), nummer })).status, HTTP_OK, `laufender Anruf ${nummer}`);

  assert.equal((await rufeAn(srv, { kunde: 2, nummer: 3 })).status, HTTP_BAD_GATEWAY, "Antwort an den Kunden, dessen Wahl scheitert");
  const gescheitert = await srv.warteBis(t, async () => {
    const beendet = (await srv.leseSpeicher()).calls.filter((call) => call.status === "failed" && call.billedAt);
    return beendet.length > 0 && beendet;
  });
  assert.deepEqual(gescheitert.map(({ to, failureReason }) => ({ to, failureReason })), [{ to: zielVon(3), failureReason: "result-unknown:start-500" }]);

  const naechster = await rufeAn(srv, { kunde: 3, nummer: 4 });
  assert.equal(naechster.status, HTTP_OK);
  await srv.warteBis(t, async () => {
    const { calls } = await srv.leseSpeicher();
    return calls.find((call) => call.id === naechster.body.callId).callControlId;
  });
});
