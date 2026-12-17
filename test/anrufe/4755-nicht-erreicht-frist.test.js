import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";

import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const MS_PER_SECOND = 1000;
const HTTP_OK = 200;
const CALL_ID = "call_4755";
const CONV_ID = "conv_4755";
const FRIST_S = 75;
const MEHRERE_ABFRAGEN = 3;
const POLL_MS = "100";
const FRISTEN_TAKT_MS = "40";
const EL_SIP = "el_convai_sip";
const TELNYX = "telnyx_budget";
const ZEITGRENZE_MS = 120_000;

const laufend = (zusatz = {}) => ({
  conversation_id: CONV_ID,
  status: "in-progress",
  transcript: [],
  metadata: { call_duration_secs: 0 },
  ...zusatz,
});

async function starteAnbieterAttrappe(gespraech) {
  const anfragen = [];
  const ereignisse = new EventEmitter();
  const server = http.createServer((req, res) => {
    anfragen.push(req.method);
    ereignisse.emit("aenderung", "attrappe");
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(req.method === "GET" ? gespraech : {}));
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    anfragen,
    ereignisse,
    close: () => new Promise((fertig) => server.close(fertig)),
  };
}

function seed({ alterS, costProfile }) {
  const start = new Date(Date.now() - alterS * MS_PER_SECOND).toISOString();
  return seedState({
    calls: [
      seedCall({
        id: CALL_ID,
        provider: "telnyx",
        costProfile,
        startedAt: start,
        answeredAt: start,
        fristAbfrageAt: start,
        maxDurationS: 3600,
        elevenlabsConversationId: CONV_ID,
      }),
    ],
  });
}

async function mitAnruf(t, { alterS, gespraech, costProfile = EL_SIP }, pruefe) {
  const attrappe = await starteAnbieterAttrappe(gespraech);
  const srv = await starteHermesAufPglite({
    env: { ELEVENLABS_API_BASE: attrappe.url, ELEVENLABS_API_KEY: "test-key", ELEVENLABS_RESULT_POLL_MS: POLL_MS, FRISTEN_TAKT_MS },
    seed: seed({ alterS, costProfile }),
  });
  try {
    await pruefe(srv, attrappe, t);
  } finally {
    await srv.stop();
    await attrappe.close();
  }
}

const leseAnruf = async (srv) => (await abrufMitFrist(`${srv.localUrl}/api/calls/${CALL_ID}`)).json();
const anrufIn = (stand) => stand.calls.find((eintrag) => eintrag.id === CALL_ID);
const imStore = async (srv) => anrufIn(await srv.leseSpeicher());
const anrufWenn = (srv, bedingung) => async () => {
  const call = await imStore(srv);
  return bedingung(call) && call;
};

async function beobachteWeiterlaufend(srv, attrappe, t) {
  await srv.warteBis(t, () => attrappe.anfragen.filter((art) => art === "GET").length >= MEHRERE_ABFRAGEN, [attrappe.ereignisse]);
  const call = await imStore(srv);
  assert.equal(call.status, "active");
  assert.equal(attrappe.anfragen.includes("DELETE"), false);
}

const beendet = (srv) => anrufWenn(srv, (call) => call.status !== "active");
const beendetMitGrund = (srv) => anrufWenn(srv, (call) => call.status === "failed" && Boolean(call.failureReason));

describe("4755 Frist und Annahme", { concurrency: 2 }, () => {
  test("4755 K1: nach 75 s ohne Annahme durch ElevenLabs ist der Anruf failed/no-answer, beim Anbieter beendet, answeredAt bleibt aus call.answered", { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitAnruf(t, { alterS: FRIST_S + 1, gespraech: laufend() }, async (srv, attrappe) => {
      const call = await srv.warteBis(t, anrufWenn(srv, (eintrag) => eintrag.status !== "active" && attrappe.anfragen.includes("DELETE")), [attrappe.ereignisse]);

      assert.equal(call.status, "failed");
      assert.equal(call.failureReason, "no-answer");
      assert.equal(call.answeredAt, call.startedAt, "answeredAt kommt allein aus call.answered, die Meldung von ElevenLabs loescht es nicht");
      const sicht = await leseAnruf(srv);
      assert.equal(sicht.status, "failed");
      assert.equal(sicht.failureReason, "no-answer");
    });
  });

  test("4755 K1: ein frischer Anruf bleibt innerhalb der Frist aktiv", { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitAnruf(t, { alterS: 0, gespraech: laufend() }, beobachteWeiterlaufend);
  });

  test("4755 K5: gesprochene Zeilen belegen die Annahme, die Frist beendet nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
    const gespraech = laufend({ transcript: [{ role: "agent", message: "Guten Tag" }] });
    await mitAnruf(t, { alterS: FRIST_S * 2, gespraech }, beobachteWeiterlaufend);
  });

  test("4755 K5: eine Anbieter-Dauer belegt die Annahme, die Frist beendet nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
    const gespraech = laufend({ metadata: { call_duration_secs: 12 } });
    await mitAnruf(t, { alterS: FRIST_S * 2, gespraech }, beobachteWeiterlaufend);
  });

  test("4755: Zeilen ohne Text zaehlen nicht als Annahme", { timeout: ZEITGRENZE_MS }, async (t) => {
    const gespraech = laufend({ transcript: [{ role: "agent", message: "" }, null] });
    await mitAnruf(t, { alterS: FRIST_S * 2, gespraech }, async (srv) => {
      const call = await srv.warteBis(t, beendet(srv));

      assert.equal(call.failureReason, "no-answer");
    });
  });

  test("4755: ein ausgehender Anruf ueber Telnyx wird nach der Frist ohne Annahme beendet", { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitAnruf(t, { alterS: FRIST_S * 2, gespraech: laufend(), costProfile: TELNYX }, async (srv, attrappe) => {
      const call = await srv.warteBis(t, anrufWenn(srv, (eintrag) => eintrag.status !== "active" && attrappe.anfragen.includes("DELETE")), [attrappe.ereignisse]);

      assert.equal(call.status, "failed");
      assert.equal(call.failureReason, "no-answer");
      assert.equal(call.answeredAt, call.startedAt, "answeredAt kommt allein aus call.answered, die Meldung von ElevenLabs loescht es nicht");
    });
  });

  test("4755 K2: meldet der Anbieter das Gespraech mit Dauer 0 als beendet, ist der Anruf sofort failed/no-answer", { timeout: ZEITGRENZE_MS }, async (t) => {
    const gespraech = laufend({ status: "done" });
    await mitAnruf(t, { alterS: 5, gespraech }, async (srv) => {
      const call = await srv.warteBis(t, beendetMitGrund(srv));

      assert.equal(call.status, "failed");
      assert.equal(call.failureReason, "no-answer");
      assert.equal(call.answeredAt, call.startedAt, "answeredAt kommt allein aus call.answered, die Meldung von ElevenLabs loescht es nicht");
      const sicht = await leseAnruf(srv);
      assert.equal(sicht.status, "failed");
      assert.equal(sicht.failureReason, "no-answer");
    });
  });
});

describe("4755 Anbieter-Ergebnis", { concurrency: 2 }, () => {
  test("4755 K2: besetzt meldet der Anbieter als Fehler 486, der Anruf ist sofort failed mit passendem Grund", { timeout: ZEITGRENZE_MS }, async (t) => {
    const gespraech = laufend({
      status: "done",
      metadata: { call_duration_secs: 0, error: { reason: "SIP Status: 486 Busy Here" } },
    });
    await mitAnruf(t, { alterS: 5, gespraech }, async (srv) => {
      const call = await srv.warteBis(t, beendetMitGrund(srv));

      assert.equal(call.status, "failed");
      assert.equal(call.failureReason, "busy");
    });
  });

  test("4755 K2: besetzt mit Carrier-Code D21 endet ebenfalls mit busy", { timeout: ZEITGRENZE_MS }, async (t) => {
    const gespraech = laufend({
      status: "done",
      metadata: { call_duration_secs: 0, error: { reason: "SIP Status: 486 Busy Here D21" } },
    });
    await mitAnruf(t, { alterS: 5, gespraech }, async (srv) => {
      const call = await srv.warteBis(t, beendetMitGrund(srv));

      assert.equal(call.status, "failed");
      assert.equal(call.failureReason, "busy");
    });
  });

  test("4755 K2: ein beendetes Gespraech mit gesprochenen Zeilen bleibt completed ohne Grund", { timeout: ZEITGRENZE_MS }, async (t) => {
    const gespraech = laufend({
      status: "done",
      transcript: [{ role: "agent", message: "Guten Tag" }],
      metadata: { call_duration_secs: 0 },
    });
    await mitAnruf(t, { alterS: 5, gespraech }, async (srv) => {
      const call = await srv.warteBis(t, beendet(srv));

      assert.equal(call.status, "completed");
      assert.equal(call.failureReason ?? null, null);
    });
  });

  test("4755 K2: ein beendetes Gespraech mit Anbieter-Dauer bleibt completed ohne Grund", { timeout: ZEITGRENZE_MS }, async (t) => {
    const gespraech = laufend({ status: "done", metadata: { call_duration_secs: 12 } });
    await mitAnruf(t, { alterS: 30, gespraech }, async (srv) => {
      const call = await srv.warteBis(t, beendet(srv));

      assert.equal(call.status, "completed");
      assert.equal(call.failureReason ?? null, null);
    });
  });

  test("4755: ein Anbieter-Ergebnis ohne metadata beendet den Anruf ohne Grund als completed", { timeout: ZEITGRENZE_MS }, async (t) => {
    const gespraech = laufend({ status: "done", metadata: undefined });
    await mitAnruf(t, { alterS: 5, gespraech }, async (srv) => {
      const call = await srv.warteBis(t, beendet(srv));

      assert.equal(call.status, "completed");
      assert.equal(call.failureReason ?? null, null);
    });
  });

  test("4755: ein laufendes Gespraech ohne metadata und ohne Transkript ist nach 75 s failed/no-answer", { timeout: ZEITGRENZE_MS }, async (t) => {
    const gespraech = laufend({ metadata: undefined, transcript: undefined });
    await mitAnruf(t, { alterS: FRIST_S + 1, gespraech }, async (srv) => {
      const call = await srv.warteBis(t, beendetMitGrund(srv));

      assert.equal(call.failureReason, "no-answer");
    });
  });

  test("4755: eine Anbieter-Dauer, die keine Zahl ist, zaehlt nicht als Annahme", { timeout: ZEITGRENZE_MS }, async (t) => {
    const gespraech = laufend({ metadata: { call_duration_secs: "12" } });
    await mitAnruf(t, { alterS: FRIST_S + 1, gespraech }, async (srv) => {
      const call = await srv.warteBis(t, beendetMitGrund(srv));

      assert.equal(call.failureReason, "no-answer");
    });
  });
});
