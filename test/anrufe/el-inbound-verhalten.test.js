import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { BASE_ENV, seedCall, seedState, TELNYX_TEST_SIGNATURE_HEADERS } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { INBOUND_FROM, INBOUND_TO, TRAEGER_SID, elInboundInitSpawnEnv, isoVor } from "../_iel-inbound-harness.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const AGENT_ID = "agent_3395_r6";
const WARTET_ID = "call_r6_wartet";
const SPAET_ID = "call_r6_spaet";
const JUNG_ID = "call_r6_jung";
const AUSGEHEND_WARTET_ID = "call_r6_aus_wartet";
const AUSGEHEND_ALT_ID = "call_r6_aus_alt";
const AUSGEHEND_JUNG_ID = "call_r6_aus_jung";
const ALT_S = 10;
const JUNG_S = 1;
const ABGELAUFEN_S = 40;
const NACH_DER_BINDUNGSFRIST_S = 9;
const ANGENOMMEN = "in-progress";
const ANBIETER_SCHLUESSEL = "KEYtest-r6";
const FRISTEN_TAKT_MS = 40;

let laufnummer = 0;
const eindeutig = () => `r6-${(laufnummer += 1)}`;

const eingehend = (id, extra = {}) =>
  seedCall({
    id,
    direction: "inbound",
    provider: "telnyx",
    from: INBOUND_FROM,
    to: INBOUND_TO,
    twilioSid: TRAEGER_SID,
    startedAt: isoVor(2),
    answeredAt: isoVor(2),
    maxDurationS: 600,
    costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI,
    ...extra,
  });

const ausgehend = (id, extra = {}) =>
  seedCall({
    id,
    direction: "outbound",
    provider: "telnyx",
    twilioSid: TRAEGER_SID,
    startedAt: isoVor(2),
    answeredAt: isoVor(2),
    maxDurationS: 600,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    ...extra,
  });

const gebunden = (sekundenHer) => ({ elevenlabsConversationId: "conv_r6", elBoundAt: () => isoVor(sekundenHer) });

const LEASE_ABGELAUFEN_SQL = "UPDATE anruf_frist SET lease_bis = NULL WHERE art = 'uebergabe'";
const EL_BOUND_AT_SQL = "UPDATE call SET el_bound_at = $2 WHERE id = $1 RETURNING id";

const NACH_START_SETZEN = Object.freeze({
  elBoundAt: async (srv, id, zeitpunkt) => {
    const { rows } = await srv.sql(EL_BOUND_AT_SQL, [id, zeitpunkt]);
    assert.equal(rows.length, 1, `${id}.elBoundAt steht in der Datenbank`);
  },
  fristUebergabeAt: (srv, id, zeitpunkt) => setzeFrist(srv.sql, { callId: id, art: "uebergabe", um: zeitpunkt }),
});

const zeitfelderNachStart = (call) => Object.entries(call).filter(([, wert]) => typeof wert === "function");

const ohneZeitfelderNachStart = (call) =>
  Object.fromEntries(Object.entries(call).filter(([, wert]) => typeof wert !== "function"));

async function setzeZeitfelderNachStart(srv, calls) {
  for (const call of calls) {
    for (const [feld, zeitpunkt] of zeitfelderNachStart(call)) {
      await NACH_START_SETZEN[feld](srv, call.id, zeitpunkt());
    }
  }
}

async function mitServer(calls, lauf, env = {}) {
  const seed = seedState({ settings: { allowSummaries: false }, calls: calls.map(ohneZeitfelderNachStart) });
  const srv = await starteHermesAufTestdatenbank({ env: { ...elInboundInitSpawnEnv(AGENT_ID), ...env }, seed });
  try {
    await setzeZeitfelderNachStart(srv, calls);
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

async function mitTraegerAnbieter(lauf) {
  const anfragen = [];
  const eingang = new EventEmitter();
  const server = http.createServer((req, res) => {
    let koerper = "";
    req.on("data", (teil) => (koerper += teil));
    req.on("end", () => {
      if (req.method === "POST") anfragen.push({ pfad: req.url, ziel: new URLSearchParams(koerper).get("Url") });
      eingang.emit("aenderung", "anfrage");
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const env = {
    TELNYX_API_BASE: `http://127.0.0.1:${server.address().port}`,
    TELNYX_API_KEY: ANBIETER_SCHLUESSEL,
    TELNYX_ACCOUNT_SID: "acct_r6",
  };
  try {
    return await lauf({ anfragen, eingang, env });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const umleitungVon = (callId) => ({
  pfad: `/v2/texml/Accounts/acct_r6/Calls/${TRAEGER_SID}`,
  ziel: `${BASE_ENV.PUBLIC_URL}/voice/el-rueckfall?callId=${callId}&quelle=frist`,
});

const post = (srv, pfad, felder = {}) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ Marke: eindeutig(), ...felder }),
  });

async function standDerAnrufe(srv) {
  const { calls } = await srv.leseSpeicher();
  return Object.fromEntries(calls.map(({ id, status, failureReason }) => [id, { status, failureReason: failureReason ?? null }]));
}

test("Kommt beim Angerufenen kein Gespräch mit der KI zustande, wird aufgelegt und der Anruf endet als gescheitert, ein schon geführtes Gespräch gilt nicht als gescheitert", { timeout: ZEITGRENZE_MS }, async () => {
  const calls = [
    ausgehend(AUSGEHEND_WARTET_ID),
    ausgehend(AUSGEHEND_JUNG_ID, gebunden(JUNG_S)),
    ausgehend(AUSGEHEND_ALT_ID, gebunden(ALT_S)),
  ];
  await mitServer(calls, async (srv) => {
    for (const id of [AUSGEHEND_WARTET_ID, AUSGEHEND_JUNG_ID, AUSGEHEND_ALT_ID]) {
      const antwort = await post(srv, `/voice/el-rueckfall?callId=${id}&quelle=dial_ende`);
      assert.equal(antwort.status, HTTP_OK, id);
      const xml = await antwort.text();
      assert.doesNotMatch(xml, /<Say/, id);
      assert.match(xml, /<Hangup\/>/, id);
    }
    await srv.hintergrund.abwarten();
    assert.deepEqual(await standDerAnrufe(srv), {
      [AUSGEHEND_WARTET_ID]: { status: "failed", failureReason: "el_uebergabe_gescheitert" },
      [AUSGEHEND_JUNG_ID]: { status: "failed", failureReason: "el_uebergabe_gescheitert" },
      [AUSGEHEND_ALT_ID]: { status: "active", failureReason: null },
    });
  });
});

test("Ist die Frist für die Übergabe an die KI beim Neustart schon abgelaufen, leitet Hermes den Anrufer genau einmal zur Fehleransage um", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitTraegerAnbieter(async ({ anfragen, eingang, env }) => {
    await mitServer([eingehend(WARTET_ID, { startedAt: isoVor(ABGELAUFEN_S), answeredAt: isoVor(ABGELAUFEN_S), fristUebergabeAt: () => isoVor(ABGELAUFEN_S) })], async (srv) => {
      await srv.warteBis(t, () => anfragen.length > 0, [eingang]);
      await srv.hintergrund.anhalten();
      await srv.sql(LEASE_ABGELAUFEN_SQL);
      await srv.hintergrund.starte("fristen");
      assert.deepEqual(anfragen, [umleitungVon(WARTET_ID)]);
    }, { ...env, FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS) });
  });
});

test("Meldet sich die KI nach dem Abheben 8 Sekunden lang nicht, wird der Anrufer zur Fehleransage umgeleitet, aber nur, wenn das Bein der KI angenommen hat und noch kein Gespräch läuft", { timeout: ZEITGRENZE_MS }, async () => {
  const calls = [eingehend(WARTET_ID), eingehend(SPAET_ID), eingehend(JUNG_ID, gebunden(JUNG_S))];
  await mitTraegerAnbieter(async ({ anfragen, env }) => {
    await mitServer(calls, async (srv) => {
      await srv.hintergrund.anhalten();
      await srv.uhr.stellen(isoVor(NACH_DER_BINDUNGSFRIST_S));
      await post(srv, `/voice/el-bein?callId=${SPAET_ID}`, { CallStatus: "ringing" });
      await post(srv, `/voice/el-bein?callId=${JUNG_ID}`, { CallStatus: ANGENOMMEN });
      await post(srv, `/voice/el-bein?callId=call_unbekannt`, { CallStatus: ANGENOMMEN });
      await post(srv, `/voice/el-bein?callId=${WARTET_ID}`, { CallStatus: ANGENOMMEN });
      await srv.hintergrund.abwarten();
      await srv.uhr.vorstellen(NACH_DER_BINDUNGSFRIST_S * 1000);
      await srv.hintergrund.starte("fristen");
      await srv.hintergrund.abwarten();
      assert.deepEqual(anfragen, [umleitungVon(WARTET_ID)]);
    }, env);
  });
});

test("Lässt sich die 8-Sekunden-Frist nach dem Abheben der KI nicht speichern, wird der wartende Anrufer nach der Frist umgeleitet, die seit dem Verbinden läuft", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitTraegerAnbieter(async ({ anfragen, env }) => {
    await mitServer([eingehend(WARTET_ID)], async (srv) => {
      await srv.hintergrund.anhalten();
      await setzeFrist(srv.sql, { callId: WARTET_ID, art: "uebergabe", um: isoVor(JUNG_S) });
      const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "anruf_frist", bei: "INSERT", wenn: "NEW.art = 'uebergabe'" });
      await post(srv, `/voice/el-bein?callId=${WARTET_ID}`, { CallStatus: ANGENOMMEN });
      await srv.warteBis(t, async () => (await stoerung.treffer()) > 0);
      await stoerung.beheben();
      await srv.hintergrund.starte("fristen");
      await srv.hintergrund.abwarten();
      assert.deepEqual(anfragen, [umleitungVon(WARTET_ID)]);
    }, env);
  });
});
