import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import http from "node:http";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { TELNYX_TEST_OWNER_NUMBER, seedState, warteAufEreignis } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const KIND_FRIST = { timeout: 30_000 };
const HOECHSTENS_WARTEN_MS = 20_000;

const ANTWORTZEIT_DES_MODELLS_MS = 4321;
const BIS_ZUM_FEHLER_VERSTRICHEN_MS = 2345;

function starteHaltendeAttrappe() {
  const angekommen = new EventEmitter();
  const anfragen = [];
  const server = http.createServer((req, res) => {
    const teile = [];
    req.on("data", (teil) => teile.push(teil));
    req.on("end", () => {
      const anfrage = { body: Buffer.concat(teile).toString("utf8"), res };
      anfragen.push(anfrage);
      angekommen.emit("anfrage", anfrage);
    });
  });
  return new Promise((bereit) =>
    server.listen(0, "127.0.0.1", () =>
      bereit({
        url: `http://127.0.0.1:${server.address().port}`,
        naechste: () =>
          anfragen.length > 0
            ? Promise.resolve(anfragen.shift())
            : once(angekommen, "anfrage", { signal: AbortSignal.timeout(HOECHSTENS_WARTEN_MS) }).then(([anfrage]) => {
                anfragen.splice(anfragen.indexOf(anfrage), 1);
                return anfrage;
              }),
        close: async () => {
          server.closeAllConnections();
          await new Promise((fertig) => server.close(fertig));
        },
      }),
    ),
  );
}

function antworteAlsModell(res) {
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      id: "msg_test_uhr",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5",
      content: [{ type: "tool_use", id: "tu_test_uhr", name: "hintergrund", input: { summary: "Zahnreinigung vereinbaren." } }],
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 60, output_tokens: 25 },
    }),
  );
}

function antworteAlsModellMitFehler(res) {
  res.writeHead(HTTP_BAD_REQUEST, { "content-type": "application/json" });
  res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "HTTP 400" } }));
}

const ANRUF_ENV = {
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  METRICS_ENABLED: "true",
  PRECALL_BRIEFING_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
};

const METRIKZEILE = /\[metrics\] llm \{/;

async function metrikDesBriefings(srv) {
  await warteAufEreignis([srv.ereignisse], () => METRIKZEILE.test(srv.stdout), { timeoutMs: HOECHSTENS_WARTEN_MS });
  const zeile = srv.stdout.split("\n").find((eintrag) => METRIKZEILE.test(eintrag));
  return JSON.parse(zeile.slice(zeile.indexOf("{")));
}

async function briefingMitAngehaltenerUhr({ vorstellenMs, antworte }) {
  const modell = await starteHaltendeAttrappe();
  try {
    const srv = await starteHermesAufPglite({
      env: { ...ANRUF_ENV, ANTHROPIC_BASE_URL: modell.url },
      seed: seedState({
        tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
        profiles: { [BOOTSTRAP_TENANT_ID]: { maxCallsPerHour: null } },
      }),
      ownerNumber: TELNYX_TEST_OWNER_NUMBER,
    });
    try {
      await uhrAnhalten(srv);
      const anruf = abrufMitFrist(
        `${srv.localUrl}/api/calls`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: "+4915112349001", objective: "Zahnreinigung", opening_sentence: satzAusAuftrag("Zahnreinigung") }) },
        { wartezeitMs: HOECHSTENS_WARTEN_MS },
      );
      const anfrage = await modell.naechste();
      assert.match(anfrage.body, /hintergrund/, "die erste Anfrage an das Sprachmodell ist das Vorab-Briefing, und ihre Zeitmessung hat begonnen");
      await uhrVorstellen(srv, vorstellenMs);
      antworte(anfrage.res);
      await anruf;
      return await metrikDesBriefings(srv);
    } finally {
      await srv.stop();
    }
  } finally {
    await modell.close();
  }
}

test("sprachmodell-dauer-folgt-der-test-uhr: antwortet das Sprachmodell, waehrend die angehaltene Test-Uhr um 4321 ms vorgestellt wird, meldet Hermes genau diese Dauer", KIND_FRIST, async () => {
  const metrik = await briefingMitAngehaltenerUhr({ vorstellenMs: ANTWORTZEIT_DES_MODELLS_MS, antworte: antworteAlsModell });
  assert.equal(metrik.outcome, "success");
  assert.equal(
    metrik.latencyMs,
    ANTWORTZEIT_DES_MODELLS_MS,
    "die gemeldete Dauer des Sprachmodells kommt aus der Zeitquelle: bei angehaltener Uhr ist sie genau die Zeit, " +
      "um die der Test die Uhr waehrend der Antwort vorgestellt hat",
  );
  assert.equal(metrik.attempts, 1);
});

test("sprachmodell-dauer-folgt-der-test-uhr: scheitert das Sprachmodell, waehrend die angehaltene Test-Uhr um 2345 ms vorgestellt wird, meldet Hermes beim Fehler genau diese Dauer", KIND_FRIST, async () => {
  const metrik = await briefingMitAngehaltenerUhr({ vorstellenMs: BIS_ZUM_FEHLER_VERSTRICHEN_MS, antworte: antworteAlsModellMitFehler });
  assert.equal(metrik.outcome, "non-transient");
  assert.equal(
    metrik.latencyMs,
    BIS_ZUM_FEHLER_VERSTRICHEN_MS,
    "auch im Fehlerfall ist die gemeldete Dauer die Zeit zwischen Beginn und Fehler auf der Uhr der Zeitquelle",
  );
});
