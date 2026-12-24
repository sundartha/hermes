import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import http from "node:http";
import { after, test } from "node:test";

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const ZEITGRENZE_MS = 120_000;

const GRUNDWARTEZEIT_MS = 2746;
const ZUFALL = 0.5;
const WARTEZEIT_VOR_DEM_ZWEITEN_VERSUCH_MS = Math.floor(ZUFALL * GRUNDWARTEZEIT_MS);

async function starteHaltendeAttrappe() {
  const angekommen = new EventEmitter();
  const anfragen = [];
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      anfragen.push(res);
      angekommen.emit("aenderung");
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
    offen: () => anfragen.length,
    naechste: async (t) => {
      await warteBis(t, { quellen: [angekommen] }, () => anfragen.length > 0);
      return anfragen.shift();
    },
  };
}

function antworteVoruebergehendGestoert(res) {
  res.writeHead(HTTP_SERVICE_UNAVAILABLE, { "content-type": "application/json" });
  res.end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "voruebergehend ueberlastet" } }));
}

const modell = await starteHaltendeAttrappe();

Object.assign(process.env, {
  ELEVENLABS_OUTBOUND_ENABLED: "false",
  PRECALL_BRIEFING_ENABLED: "false",
  LLM_BACKOFF_MS: String(GRUNDWARTEZEIT_MS),
});

const { BASE_ENV } = await import("../helpers.js");
BASE_ENV.ANTHROPIC_BASE_URL = modell.url;
BASE_ENV.METRICS_ENABLED = "true";
const { starteHermesMitPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "", ohneStartanruf: true });
const store = await import("../../src/store.js");
const { warteBis } = await import("../pg-helpers.js");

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

test("#8555 K4.4: nach einem voruebergehenden Fehler bei der Zusammenfassung stellt Hermes beim Abschluss keinen Wecker fuer einen zweiten Versuch, sondern laesst das Nachholen dem Minutenlauf: genau eine Modellanfrage, das Transkript bleibt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = laufendesHermes();
  const callId = await beendeterAnruf(hermes);
  const protokoll = protokollMitschreiben(t);
  t.mock.method(Math, "random", () => ZUFALL);
  const wecker = t.mock.method(globalThis, "setTimeout");
  let anfragen = 0;

  const ende = hermes.aufwaermen(`/voice/status?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallStatus: "completed" }).toString(),
  });
  antworteVoruebergehendGestoert(await modell.naechste(t));
  anfragen += 1;
  const antwort = await ende;
  assert.equal(antwort.status, HTTP_OK);
  await antwort.arrayBuffer();
  await warteBis(t, { quellen: [protokoll.neu] }, () => protokoll.zeilen.some((zeile) => zeile.startsWith("[summary]")));

  assert.equal(anfragen + modell.offen(), 1, "beim Abschluss fragt Hermes das Sprachmodell genau einmal");
  const gestellteWecker = wecker.mock.calls.map((aufruf) => aufruf.arguments[1]);
  assert.deepEqual(
    gestellteWecker.filter((ms) => ms === WARTEZEIT_VOR_DEM_ZWEITEN_VERSUCH_MS),
    [],
    "kein Wecker fuer einen zweiten Versuch (Math.floor(0.5 * 2746) = 1373 ms); den naechsten Versuch macht der Minutenlauf",
  );
  const zeilen = await store.leseCallUngebunden(callId);
  assert.equal(zeilen.transcript.length, 2, "das Transkript bleibt fuer den naechsten Versuch");
});
