import { test } from "node:test";
import assert from "node:assert/strict";

import { planProfileFor } from "../../src/begriffe/plans.ts";
import { nowSeconds, seedCall, seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const TENANT = "t_im_gespraech";
const ZEITGRENZE_MS = 120_000;
const HTTP_NOT_FOUND = 404;
const MS_JE_S = 1000;
const KUNDE_LESEN = /FROM tenant t\s/;
const KUNDE_LESEN_LOG = "[pg] kunde lesen fehlgeschlagen";

const CONSULT_PATH = "/webhooks/elevenlabs/consult";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = "im-gespraech-werkzeug-geheimnis";
const CALL_ID = "call_im_gespraech";
const GESPRAECH = "conv_im_gespraech";
const FRAGE = "Darf ich den Termin am Donnerstag zusagen?";
const KEIN_ANRUF = { error: "kein_laufender_anruf" };

const RECHTE_ENV = Object.freeze({
  MULTI_TENANT: "true",
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
  CONSULT_WAIT_MS: "200",
  CONSULT_OPEN_MS: "1500",
  EL_CONSULT_DELIVERY_MS: "400",
  EL_CONSULT_ACK_MS: "400",
  EL_CONSULT_ANSWER_MS: "1500",
});

function seed(rechte) {
  return seedState({
    tenants: [{ id: TENANT, status: "active", ownerName: "Kunde Beispiel", kycLevel: "card", ...kontingentSaat() }],
    profiles: { [TENANT]: { ...planProfileFor("business"), ...rechte } },
    calls: [
      seedCall({
        id: CALL_ID,
        tenantId: TENANT,
        status: "active",
        direction: "outbound",
        maxDurationS: 600,
        answeredAt: new Date(nowSeconds() * MS_JE_S).toISOString(),
        elevenlabsConversationId: GESPRAECH,
      }),
    ],
  });
}

async function mitInstanzB(rechte, lauf) {
  let srv = null;
  try {
    srv = await starteHermesAufTestdatenbank({ env: RECHTE_ENV, seed: seed(rechte) });
    await srv.leseSpeicher();
    return await lauf({ srv });
  } finally {
    await srv?.stop();
  }
}

const rechteAufA = (srv, rechte) =>
  srv.sql("UPDATE profile SET data = data || $2::jsonb WHERE tenant_id = $1", [TENANT, JSON.stringify(rechte)]);

const werkzeug = (srv, pfad, koerper) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [TOOL_TOKEN_HEADER]: TOOL_TOKEN },
    body: JSON.stringify({ conversation_id: GESPRAECH, ...koerper }),
  });

const rueckfrage = (srv) => werkzeug(srv, CONSULT_PATH, { question: FRAGE });

const rueckfragenAmAnruf = async (srv) => {
  const anruf = (await srv.leseSpeicher()).calls.find((call) => call.id === CALL_ID);
  return Array.isArray(anruf?.consults) ? anruf.consults.length : 0;
};

async function abgelehnt(antwort, was) {
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_NOT_FOUND, `${was} muss abgelehnt werden, war ${antwort.status}: ${text}`);
  assert.deepEqual(JSON.parse(text), KEIN_ANRUF);
}

async function angenommen(antwort, was) {
  assert.ok(antwort.ok, `${was} muss angenommen werden, war ${antwort.status}: ${await antwort.clone().text()}`);
}

test("schaltet A die Rueckfrage ab, lehnt B die Rueckfrage im laufenden Gespraech ab, und beim Kunden kommt keine Frage an", { timeout: ZEITGRENZE_MS }, async () => {
  await mitInstanzB({ allowConsult: true }, async ({ srv }) => {
    await rechteAufA(srv, { allowConsult: false });

    await abgelehnt(await rueckfrage(srv), "die Rueckfrage nach dem Abschalten auf A");
    assert.equal(await rueckfragenAmAnruf(srv), 0, "B hat die Frage trotz abgeschaltetem Recht an den Kunden weitergereicht");
  });
});

test("schaltet A die Rueckfrage ein, nimmt B die Rueckfrage im laufenden Gespraech an", { timeout: ZEITGRENZE_MS }, async () => {
  await mitInstanzB({ allowConsult: false }, async ({ srv }) => {
    await rechteAufA(srv, { allowConsult: true });

    await angenommen(await rueckfrage(srv), "die Rueckfrage nach dem Einschalten auf A");
    assert.equal(await rueckfragenAmAnruf(srv), 1);
  });
});

test("ist der Kunde nicht lesbar, lehnt B die Rueckfrage im laufenden Gespraech ab, obwohl seine Kopie sie erlaubt, und meldet den Lesefehler", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitInstanzB({ allowConsult: true }, async ({ srv }) => {
    await srv.stoeren.mitFehler(KUNDE_LESEN);

    await abgelehnt(await rueckfrage(srv), "die Rueckfrage bei nicht lesbarem Kunden");
    await srv.warteBis(t, () => srv.stdout.includes(KUNDE_LESEN_LOG));

    await srv.stoeren.aufheben();
    assert.equal(await rueckfragenAmAnruf(srv), 0, "bei nicht lesbarem Kunden darf keine Frage beim Kunden ankommen");
  });
});
