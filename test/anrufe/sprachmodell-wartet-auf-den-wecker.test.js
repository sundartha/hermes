import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import http from "node:http";
import { test } from "node:test";

import { BASE_ENV, TELNYX_TEST_SIGNATURE_HEADERS, seedCall, seedState, seedWithTelnyxNumber, tempDataDir, warteAufEreignis } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { serverImportieren } from "../abrechnung/server-mit-testdatenbank.js";

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const HOECHSTENS_WARTEN_MS = 20_000;
const DATEI_FRIST = { timeout: 60_000 };

const GRUNDWARTEZEIT_MS = 2746;
const ZUFALL = 0.5;
const WARTEZEIT_VOR_DEM_ZWEITEN_VERSUCH_MS = Math.floor(ZUFALL * GRUNDWARTEZEIT_MS);

const ANRUF = "call_wecker_zusammenfassung";
const GESPRAECH_AM = "2026-12-01T10:00:00.000Z";

function starteHaltendeAttrappe() {
  const angekommen = new EventEmitter();
  const anfragen = [];
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      anfragen.push(res);
      angekommen.emit("anfrage", res);
    });
  });
  return new Promise((bereit) =>
    server.listen(0, "127.0.0.1", () =>
      bereit({
        url: `http://127.0.0.1:${server.address().port}`,
        naechste: () =>
          anfragen.length > 0
            ? Promise.resolve(anfragen.shift())
            : once(angekommen, "anfrage", { signal: AbortSignal.timeout(HOECHSTENS_WARTEN_MS) }).then(([res]) => {
                anfragen.splice(anfragen.indexOf(res), 1);
                return res;
              }),
        close: async () => {
          server.closeAllConnections();
          await new Promise((fertig) => server.close(fertig));
        },
      }),
    ),
  );
}

function antworteVoruebergehendGestoert(res) {
  res.writeHead(HTTP_SERVICE_UNAVAILABLE, { "content-type": "application/json" });
  res.end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "voruebergehend ueberlastet" } }));
}

function antworteAlsZusammenfassung(res) {
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      id: "msg_wecker_zusammenfassung",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5",
      content: [{ type: "text", text: JSON.stringify({ summary: "Termin vereinbart.", objective_achieved: "yes" }) }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 60, output_tokens: 25 },
    }),
  );
}

function hermesUmgebung(modellUrl) {
  const seed = seedState({
    ...seedWithTelnyxNumber(),
    calls: [
      seedCall({
        id: ANRUF,
        direction: "outbound",
        twilioSid: `CA${ANRUF}`,
        from: "+4915255555555",
        to: "+4915112345678",
        maxDurationS: 600,
        transcript: [
          { role: "agent", text: "Guten Tag, ich rufe wegen eines Termins an.", at: GESPRAECH_AM },
          { role: "user", text: "Donnerstag um zehn passt.", at: GESPRAECH_AM },
        ],
      }),
    ],
  });
  Object.assign(process.env, BASE_ENV, {
    DATA_DIR: tempDataDir(seed),
    ANTHROPIC_BASE_URL: modellUrl,
    ALLOWED_COUNTRY_CODES: "+49",
    FAKE_ORIGINATE: "true",
    ELEVENLABS_OUTBOUND_ENABLED: "false",
    PRECALL_BRIEFING_ENABLED: "false",
    METRICS_ENABLED: "true",
    LLM_BACKOFF_MS: String(GRUNDWARTEZEIT_MS),
  });
}

function protokollMitschreiben(t) {
  const zeilen = [];
  const neu = new EventEmitter();
  const mitschreiben = (...teile) => {
    zeilen.push(teile.map(String).join(" "));
    neu.emit("aenderung");
  };
  t.mock.method(console, "log", mitschreiben);
  t.mock.method(console, "warn", mitschreiben);
  t.mock.method(console, "error", mitschreiben);
  return { zeilen, neu };
}

test("sprachmodell-wartet-auf-den-wecker: nach einem voruebergehenden Fehler bei der Zusammenfassung stellt Hermes einen Wecker mit der Wartezeit 1373 ms (Zufall 0,5 mal Grundwartezeit 2746 ms) und fragt erst danach erneut", DATEI_FRIST, async (t) => {
  const modell = await starteHaltendeAttrappe();
  t.after(() => modell.close());
  hermesUmgebung(modell.url);
  const protokoll = protokollMitschreiben(t);
  const server = await serverImportieren();
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const basis = `http://127.0.0.1:${server.address().port}`;

  t.mock.method(Math, "random", () => ZUFALL);
  const wecker = t.mock.method(globalThis, "setTimeout");

  const ende = abrufMitFrist(
    `${basis}/voice/status?callId=${ANRUF}`,
    {
      method: "POST",
      headers: TELNYX_TEST_SIGNATURE_HEADERS,
      body: new URLSearchParams({ CallSid: `CA${ANRUF}`, CallStatus: "completed" }),
    },
    { wartezeitMs: HOECHSTENS_WARTEN_MS },
  );
  antworteVoruebergehendGestoert(await modell.naechste());
  antworteAlsZusammenfassung(await modell.naechste());
  await ende;
  await warteAufEreignis([protokoll.neu], () => protokoll.zeilen.some((zeile) => /\[metrics\] llm \{.*"outcome":"success"/.test(zeile)), {
    timeoutMs: HOECHSTENS_WARTEN_MS,
  });

  const metrik = protokoll.zeilen.find((zeile) => /\[metrics\] llm \{.*"outcome":"success"/.test(zeile));
  assert.equal(JSON.parse(metrik.slice(metrik.indexOf("{"))).attempts, 2, "nach dem Wecker fragt Hermes das Sprachmodell genau einmal erneut");
  const gestellteWecker = wecker.mock.calls.map((aufruf) => aufruf.arguments[1]);
  const wartezeiten = gestellteWecker.filter((ms) => ms === WARTEZEIT_VOR_DEM_ZWEITEN_VERSUCH_MS);
  assert.deepEqual(
    wartezeiten,
    [WARTEZEIT_VOR_DEM_ZWEITEN_VERSUCH_MS],
    "vor dem zweiten Versuch wartet Hermes auf genau einen Wecker mit der Wartezeit aus Grundwartezeit und Zufall " +
      "(Math.floor(0.5 * 2746) = 1373, Quelle backoffDelay im Sprachmodell-Client llm.js, BACKOFF_FACTOR ** 0 = 1)",
  );
});
