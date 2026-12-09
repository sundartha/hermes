import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import http from "node:http";
import { after, test } from "node:test";

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const HOECHSTENS_WARTEN_MS = 20_000;
const DATEI_FRIST = { timeout: 60_000 };

const GRUNDWARTEZEIT_MS = 2746;
const ZUFALL = 0.5;
const WARTEZEIT_VOR_DEM_ZWEITEN_VERSUCH_MS = Math.floor(ZUFALL * GRUNDWARTEZEIT_MS);
const ZUSAMMENFASSUNG = "Termin vereinbart.";

async function starteHaltendeAttrappe() {
  const angekommen = new EventEmitter();
  const anfragen = [];
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      anfragen.push(res);
      angekommen.emit("anfrage", res);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  after(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    naechste: () =>
      anfragen.length > 0
        ? Promise.resolve(anfragen.shift())
        : once(angekommen, "anfrage", { signal: AbortSignal.timeout(HOECHSTENS_WARTEN_MS) }).then(([res]) => {
            anfragen.splice(anfragen.indexOf(res), 1);
            return res;
          }),
  };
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
      content: [{ type: "text", text: JSON.stringify({ summary: ZUSAMMENFASSUNG, objective_achieved: "yes" }) }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 60, output_tokens: 25 },
    }),
  );
}

const modell = await starteHaltendeAttrappe();

Object.assign(process.env, {
  ELEVENLABS_OUTBOUND_ENABLED: "false",
  PRECALL_BRIEFING_ENABLED: "false",
  LLM_BACKOFF_MS: String(GRUNDWARTEZEIT_MS),
});

const { BASE_ENV, warteAufEreignis } = await import("../helpers.js");
BASE_ENV.ANTHROPIC_BASE_URL = modell.url;
BASE_ENV.METRICS_ENABLED = "true";
const { starteHermesMitPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "", ohneStartanruf: true });
const store = await import("../../src/store.js");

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

async function beendeterAnruf(hermes) {
  await hermes.anmelden();
  const tenantId = await hermes.betreiberDarfAnrufen();
  const call = store.createCall({ direction: "outbound", from: "+4915112345678", to: "+4915199999999", goal: "Termin", tenantId, provider: "telnyx" });
  await store.persistCall(call.id);
  await store.markAnswered(call.id);
  await store.addTranscript(call.id, "agent", "Guten Tag, ich rufe wegen eines Termins an.");
  await store.addTranscript(call.id, "caller", "Donnerstag um zehn passt.");
  await store.drainFlushes();
  return call.id;
}

test("sprachmodell-wartet-auf-den-wecker: nach einem voruebergehenden Fehler bei der Zusammenfassung stellt Hermes einen Wecker mit der Wartezeit 1373 ms (Zufall 0,5 mal Grundwartezeit 2746 ms) und fragt erst danach erneut", DATEI_FRIST, async (t) => {
  const hermes = laufendesHermes();
  const callId = await beendeterAnruf(hermes);
  const protokoll = protokollMitschreiben(t);
  t.mock.method(Math, "random", () => ZUFALL);
  const wecker = t.mock.method(globalThis, "setTimeout");

  const ende = hermes.aufwaermen(`/voice/status?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallStatus: "completed" }).toString(),
  });
  antworteVoruebergehendGestoert(await modell.naechste());
  antworteAlsZusammenfassung(await modell.naechste());
  const antwort = await ende;
  assert.equal(antwort.status, HTTP_OK);
  await antwort.arrayBuffer();
  const erfolg = (zeile) => /\[metrics\] llm \{.*"outcome":"success"/.test(zeile);
  await warteAufEreignis([protokoll.neu], () => protokoll.zeilen.some(erfolg), { timeoutMs: HOECHSTENS_WARTEN_MS });

  const metrik = protokoll.zeilen.find(erfolg);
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
