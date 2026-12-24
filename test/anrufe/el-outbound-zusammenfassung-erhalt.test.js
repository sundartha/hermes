import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { seedState, seedCall, DOMESTIC_TEST_NUMBER } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;

const speicherStandBis = (t, srv, genug) =>
  srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    return genug(stand) && stand;
  });

const HTTP_OK = 200;
const BESTEHEND = "Bestehende Zusammenfassung aus dem Anruf.";
const NEU = "Neue Zusammenfassung vom Modell.";
const ANSWERED_AT = "2026-01-01T00:00:00.000Z";
const ENDED_AT = "2026-01-01T00:05:00.000Z";

let modellText = "{}";
let modellAnfragen = 0;
const stub = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    modellAnfragen += 1;
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        id: "msg_el_zusammenfassung",
        type: "message",
        role: "assistant",
        model: "claude-haiku-4-5",
        content: [{ type: "text", text: modellText }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 5, output_tokens: 5 },
      }),
    );
  });
});
await new Promise((bereit) => stub.listen(0, "127.0.0.1", bereit));
after(() => stub.close());

const zusammenfassungGespeichert = ({ anruf }) => (stand) => anruf(stand).objectiveAchieved === "unclear";
const zusammenfassungGescheitert = ({ srv }) => () => modellAnfragen >= 1 && srv.stdout.includes("[summary]");

async function beendeElOutbound(t, modell, fertig = zusammenfassungGespeichert) {
  modellText = modell;
  modellAnfragen = 0;
  const seed = seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas" }],
    numbers: [
      {
        id: "num_el",
        e164: DOMESTIC_TEST_NUMBER.e164,
        tenantId: BOOTSTRAP_TENANT_ID,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
      },
    ],
    calls: [
      seedCall({
        id: "el_zus",
        direction: "outbound",
        provider: "telnyx",
        costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
        from: DOMESTIC_TEST_NUMBER.e164,
        status: "completed",
        answeredAt: ANSWERED_AT,
        endedAt: ENDED_AT,
        summary: BESTEHEND,
        transcript: [{ role: "caller", text: "Guten Tag, ich moechte einen Termin.", at: ANSWERED_AT }],
      }),
    ],
  });
  const srv = await starteHermesAufPglite({
    env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${stub.address().port}` },
    seed,
  });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=el_zus`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: "completed" }),
    });
    assert.equal(res.status, HTTP_OK);
    const anruf = (stand) => stand.calls.find((c) => c.id === "el_zus");
    const stand = await speicherStandBis(t, srv, fertig({ srv, anruf }));
    return anruf(stand);
  } finally {
    await srv.stop();
  }
}

test("ElevenLabs-Outbound: leere Modell-Zusammenfassung gilt als gescheitert, die bestehende Kurzfassung bleibt unveraendert und das Transkript fuer den Minutenlauf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anruf = await beendeElOutbound(t, '{"summary": ""}', zusammenfassungGescheitert);
  assert.equal(anruf.summary, BESTEHEND);
  assert.ok(anruf.transcript.length > 0, "ohne eigene Zusammenfassung bleibt das Transkript fuer den naechsten Versuch");
});

test("ElevenLabs-Outbound: nichtleere Modell-Zusammenfassung ersetzt die bestehende", { timeout: ZEITGRENZE_MS }, async (t) => {
  assert.equal((await beendeElOutbound(t, JSON.stringify({ summary: NEU }))).summary, NEU);
});
