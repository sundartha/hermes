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
const ZEITGRENZE_MS = 120_000;
const FREI_SPAETESTENS_MS = 20_000;
const WAHL_PFAD = "/v2/calls";
const TTS_PFAD = "/v1/text-to-speech/";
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

function starteAnbieter({ startPfad, startNummerMitFehler, scheitertMit, erfolg }) {
  let starts = 0;
  return starteAttrappe((req, res) => {
    req.resume();
    req.on("end", () => {
      if (req.url.startsWith(TTS_PFAD)) {
        res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
        return res.end(Buffer.alloc(AUDIO_BYTES, 1));
      }
      if (!req.url.startsWith(startPfad)) {
        res.writeHead(HTTP_OK, { "content-type": "application/json" });
        return res.end(JSON.stringify({ data: { result: "ok" } }));
      }
      starts += 1;
      if (starts === startNummerMitFehler) {
        if (scheitertMit === null) return req.socket.destroy();
        res.writeHead(scheitertMit);
        return res.end();
      }
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify(erfolg(starts)));
    });
  });
}

async function rufeAnMitKoerper(srv, index, nummer) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Tenant": kundeVon(index) },
    body: JSON.stringify({
      to: zielVon(nummer),
      objective: "Tisch reservieren (Startfehler)",
      opening_sentence: "Es geht um Folgendes: Tisch reservieren (Startfehler).",
    }),
  });
  return { status: res.status, body: await res.json() };
}

const rufeAn = async (srv, index, nummer) => (await rufeAnMitKoerper(srv, index, nummer)).status;

const WEGE = [
  {
    name: "ElevenLabs",
    kunden: 4,
    belegt: 3,
    startPfad: WAHL_PFAD,
    erfolg: (nummer) => ({ data: { call_control_id: calleeVon(`su_${nummer}`), result: "ok" } }),
    env: (anbieter) => ({
      ...vorspannUmgebung({ attrappe: anbieter, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "su" }),
      ...vorspannMandantenUmgebung(Array.from({ length: 4 }, (_, index) => kundeVon(index))),
    }),
  },
];

const FAELLE = [
  { name: "HTTP 500", scheitertMit: 500, antwort: 502, grund: "result-unknown:start-500" },
  { name: "Verbindung ohne Antwort abgebrochen", scheitertMit: null, antwort: 500, grund: "result-unknown:start-no-status" },
  { name: "HTTP 400", scheitertMit: 400, antwort: 502, grund: "not-placed:start-400" },
  { name: "HTTP 422", scheitertMit: 422, antwort: 502, grund: "not-placed:start-422" },
  { name: "HTTP 429", scheitertMit: 429, antwort: 502, grund: "at-capacity:start-429" },
];

async function belegePlaetze(srv, anzahl) {
  for (let nummer = 1; nummer <= anzahl; nummer += 1)
    assert.equal(await rufeAn(srv, Math.floor((nummer - 1) / ANRUFE_PRO_KUNDE), nummer), HTTP_OK, `Anruf ${nummer}`);
}

for (const weg of WEGE)
  for (const fall of FAELLE) {
    test(`${weg.name}-Startfehler ${fall.name}: Platz sofort frei, Kundenantwort ${fall.antwort}, Grund ${fall.grund}`, { timeout: ZEITGRENZE_MS }, async (t) => {
      const anbieter = await starteAnbieter({
        startPfad: weg.startPfad,
        startNummerMitFehler: weg.belegt + 1,
        scheitertMit: fall.scheitertMit,
        erfolg: weg.erfolg,
      });
      const srv = await starteHermesAufTestdatenbank({ env: weg.env(anbieter), seed: seedKunden(weg.kunden) });
      try {
        await belegePlaetze(srv, weg.belegt);
        const fehlerNummer = weg.belegt + 1;
        const fehlerKunde = Math.floor(weg.belegt / ANRUFE_PRO_KUNDE);
        assert.equal(await rufeAn(srv, fehlerKunde, fehlerNummer), fall.antwort, "Antwort an den Kunden beim Startfehler");
        const stand = await srv.warteBis(t, async () => {
          const gelesen = await srv.leseSpeicher();
          return gelesen.calls.some((call) => call.status === "failed" && Boolean(call.billedAt)) && gelesen;
        });
        assert.deepEqual(stand.calls.filter((call) => call.status === "failed").map((call) => call.failureReason), [fall.grund]);
        const folgeAnruf = await rufeAnMitKoerper(srv, weg.kunden - 1, fehlerNummer + 1);
        assert.equal(folgeAnruf.status, HTTP_OK);
        assert.equal(folgeAnruf.body.status, "dialing");
        const folgeCallId = folgeAnruf.body.callId;
        const gewaehlt = (zustand) => Boolean(zustand.calls.find((call) => call.id === folgeCallId).callControlId);
        const bisGewaehlt = srv.warteBis({ signal: AbortSignal.timeout(FREI_SPAETESTENS_MS) }, async () => gewaehlt(await srv.leseSpeicher()));
        assert.ok(await bisGewaehlt.then(() => true, () => false), "kein Anruf laeuft und kein Auflegen ist offen: der Folgeanruf wird sofort gewaehlt");
      } finally {
        await srv.stop();
        await anbieter.close();
      }
    });
  }
