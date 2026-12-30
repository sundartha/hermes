import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const MS_JE_S = 1000;
const ZEITGRENZE_MS = 120_000;
const RUECKFRAGE = "c0";
const MIT_RECHT = { tenantId: "t_tore_mit_recht", callId: "call_tore_mit_recht" };
const OHNE_RECHT = { tenantId: "t_tore_ohne_recht", callId: "call_tore_ohne_recht" };

const mandantMitAnruf = ({ tenantId, callId }) => ({
  tenant: { id: tenantId, idpSubject: `sub-${tenantId}`, status: "active", ownerName: "Kunde", kycLevel: "card" },
  call: seedCall({ id: callId, tenantId, status: "active", direction: "outbound", maxDurationS: 600 }),
});

async function legeOffeneRueckfrageAn(srv, { callId }) {
  const rueckfrage = {
    id: RUECKFRAGE,
    seq: 0,
    questions: ["Welcher Termin passt?"],
    status: "open",
    askedAt: new Date(nowSeconds() * MS_JE_S).toISOString(),
    answeredAt: null,
    answeredFacts: 0,
  };
  await srv.sql("UPDATE call SET consults = $2 WHERE id = $1", [callId, JSON.stringify([rueckfrage])]);
}

async function beantworte(srv, { tenantId, callId }) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/consult/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-internal-identity": "alice", "x-internal-tenant": tenantId },
    body: JSON.stringify({ event_id: RUECKFRAGE, answers: ["Dienstag passt"] }),
  });
  const { rows } = await srv.sql("SELECT consults FROM call WHERE id = $1", [callId]);
  const [{ consults }] = rows;
  const [rueckfrage] = consults;
  return { status: antwort.status, rueckfrage: rueckfrage.status };
}

test("consult-tore: am selben Hermes beantwortet nur der Mandant mit Rueckfrage-Recht seine Rueckfrage, auch bei geschlossenem In-Call-Tor", { timeout: ZEITGRENZE_MS }, async () => {
  const bestand = [MIT_RECHT, OHNE_RECHT].map(mandantMitAnruf);
  const srv = await starteHermesAufTestdatenbank({
    env: { CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true", IN_CALL_CONSULT_ENABLED: "false" },
    seed: seedState({
      tenants: bestand.map(({ tenant }) => tenant),
      calls: bestand.map(({ call }) => call),
      profiles: {
        [MIT_RECHT.tenantId]: { allowConsult: true },
        [OHNE_RECHT.tenantId]: { allowConsult: false },
      },
    }),
  });
  try {
    await legeOffeneRueckfrageAn(srv, MIT_RECHT);
    await legeOffeneRueckfrageAn(srv, OHNE_RECHT);

    assert.deepEqual(await beantworte(srv, OHNE_RECHT), { status: HTTP_FORBIDDEN, rueckfrage: "open" });
    assert.deepEqual(await beantworte(srv, MIT_RECHT), { status: HTTP_OK, rueckfrage: "answered" });
  } finally {
    await srv.stop();
  }
});
