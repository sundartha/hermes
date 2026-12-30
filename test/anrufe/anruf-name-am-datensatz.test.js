import assert from "node:assert/strict";
import { test } from "node:test";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import { planProfileFor } from "../../src/begriffe/plans.ts";
import {
  mcpPost,
  readToolResult,
  seedState,
  startIdp,
  toolCall,
  EL_OUTBOUND_BOOT_ENV,
} from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const TENANT = "t_nd_eins";
const SUB = "sub-nd-eins";
const ABSENDER = "+4915110000093";
const AUFTRAG = "Ich möchte einen Haarschnitt für Donnerstagvormittag buchen.";
const ZEITGRENZE_MS = 120_000;

async function anrufzeile(srv, callId) {
  const { rows } = await srv.sql("SELECT to_jsonb(call) AS zeile FROM call WHERE id = $1", [callId]);
  return rows[0]?.zeile ?? null;
}

async function anrufImSpeicher(t, srv, callId) {
  await srv.warteBis(t, () => anrufzeile(srv, callId));
  const zustand = await srv.leseSpeicher();
  return zustand.calls.find((c) => c.id === callId);
}

function seed() {
  return seedState({
    tenants: [{ id: TENANT, idpSubject: SUB, status: "active", ownerName: "Nd Kunde", kycLevel: "card", ...kontingentSaat() }],
    profiles: { [TENANT]: { ...planProfileFor("business"), maxCallsPerHour: 100 } },
    numbers: [
      {
        id: "num_nd",
        e164: ABSENDER,
        tenantId: TENANT,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
        providerAgentPhoneNumberId: "phnum_h2t1_1",
      },
    ],
  });
}

async function mitServer(t, lauf) {
  const idp = await startIdp();
  let srv = await starteHermesAufTestdatenbank({
    env: {
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
      MULTI_TENANT: "true",
      ...EL_OUTBOUND_BOOT_ENV,
      ...vorspannMandantenUmgebung([TENANT]),
      MCP_UI_ENABLED: "true",
    },
    seed: seed(),
  });
  const platziere = async (to, zusatz) => {
    const antwort = await readToolResult(
      await mcpPost(`${srv.localUrl}/mcp`, await idp.sign({ sub: SUB }), toolCall("place_call", { to, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG), language: "de", ...zusatz })),
    );
    assert.notEqual(antwort.isError, true, JSON.stringify(antwort));
    assert.ok(antwort.structuredContent, JSON.stringify(antwort));
    return anrufImSpeicher(t, srv, antwort.structuredContent.call_id);
  };
  const direkt = async (to, zusatz) => {
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Tenant": TENANT },
      body: JSON.stringify({ to, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG), ...zusatz }),
    });
    assert.equal(antwort.status, 200, await antwort.clone().text());
    const { callId } = await antwort.json();
    return anrufImSpeicher(t, srv, callId);
  };
  const zeileVon = (callId) => anrufzeile(srv, callId);
  const nachNeustart = async (callId) => {
    srv = await srv.neustart();
    return anrufImSpeicher(t, srv, callId);
  };
  try {
    await lauf({ platziere, direkt, zeileVon, nachNeustart });
  } finally {
    await srv.stop();
    await idp.close();
  }
}

test("name-am-anruf: place_call mit Namen legt den Namen ohne Leerraum am Rand am Anrufdatensatz ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer(t, async ({ platziere, zeileVon, nachNeustart }) => {
    const anruf = await platziere("+49 211 5550142", { recipient_name: "  Salon Mia " });
    assert.equal(anruf.recipientName, "Salon Mia", "Postgres legt den Namen der Gegenstelle ohne Leerraum am Rand am Anruf ab");
    assert.equal((await zeileVon(anruf.id)).recipient_name, "Salon Mia", "die Zeile call in Postgres trägt den Namen der Gegenstelle in recipient_name");
    assert.equal((await nachNeustart(anruf.id)).recipientName, "Salon Mia", "nach dem Neustart steht der Name der Gegenstelle weiter am Anruf");
  });
});

test("name-am-anruf: place_call ohne oder mit leerem Namen lässt den Namen am Anrufdatensatz null", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer(t, async ({ platziere }) => {
    assert.equal((await platziere("+49 211 5550143", {})).recipientName, null);
    assert.equal((await platziere("+49 211 5550144", { recipient_name: "   " })).recipientName, null);
  });
});

test("name-am-anruf: die Anruf-Route nimmt einen Namen mit genau 80 Zeichen an", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer(t, async ({ direkt }) => {
    const achtzig = "a".repeat(80);
    assert.equal((await direkt("+49 211 5550145", { recipient_name: achtzig })).recipientName, achtzig);
  });
});

test("name-am-anruf: die Anruf-Route verwirft einen Namen mit 81 Zeichen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer(t, async ({ direkt }) => {
    assert.equal((await direkt("+49 211 5550146", { recipient_name: "a".repeat(81) })).recipientName, null);
  });
});

test("name-am-anruf: die Anruf-Route verwirft einen Namen, der kein Text ist", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer(t, async ({ direkt }) => {
    assert.equal((await direkt("+49 211 5550147", { recipient_name: 42 })).recipientName, null);
  });
});
