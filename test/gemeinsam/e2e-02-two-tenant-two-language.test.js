import { test } from "node:test";
import assert from "node:assert/strict";
import { postTelnyxIncoming, postElRueckfall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { kontingentSaat } from "./kontingent-saat.js";
import { gesprocheneSaetze } from "../helpers/gesprochene-saetze.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const ZEITGRENZE_MS = 120_000;
const DEUTSCHE_NUMMER = "+4915100000101";
const US_NUMMER = "+12025550101";

const KUNDEN_AKTIV = [{ text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", werte: [["t_de", "t_us"]] }];

const nummer = (id, e164, tenantId) => ({ id, e164, tenantId, provider: "telnyx", status: "active", providerNumberId: null });

const kundeMitDeutscherUndKundeMitUsNummer = (inhaberUsNummer) => ({
  tenants: [
    { id: BOOTSTRAP_TENANT_ID, status: "active" },
    { id: "t_de", status: "active", ownerName: "Anna Schmidt", ...kontingentSaat() },
    { id: "t_us", status: "active", ownerName: inhaberUsNummer, ...kontingentSaat() },
  ],
  numbers: [
    nummer("num_owner", "+4915199999999", BOOTSTRAP_TENANT_ID),
    nummer("num_de", DEUTSCHE_NUMMER, "t_de"),
    nummer("num_us", US_NUMMER, "t_us"),
  ],
});

async function mitHermes({ inhaberUsNummer }, lauf) {
  const srv = await starteHermesAufTestdatenbank({ seed: kundeMitDeutscherUndKundeMitUsNummer(inhaberUsNummer), vorStart: KUNDEN_AKTIV });
  try {
    await lauf(srv);
  } finally {
    await srv.stop();
  }
}

async function ansageBeiAusfallVonElevenLabs(srv, { to, callSid }) {
  assert.equal((await postTelnyxIncoming(srv, { to, callSid })).status, 200);
  const { calls } = await srv.leseSpeicher();
  const antwort = await postElRueckfall(srv, { callId: calls.find((call) => call.twilioSid === callSid).id });
  assert.equal(antwort.status, 200);
  return antwort.text();
}

test("Wer eine deutsche oder eine US-Nummer anruft, hört die Ansage auf Englisch", { timeout: ZEITGRENZE_MS }, async () => {
  await mitHermes({ inhaberUsNummer: "Bob Example" }, async (srv) => {
    const [deutscheNummer, usNummer] = await Promise.all([
      ansageBeiAusfallVonElevenLabs(srv, { to: DEUTSCHE_NUMMER, callSid: "CAe2e02de" }),
      ansageBeiAusfallVonElevenLabs(srv, { to: US_NUMMER, callSid: "CAe2e02us" }),
    ]);
    assert.deepEqual(
      { deutscheNummer: gesprocheneSaetze(deutscheNummer), usNummer: gesprocheneSaetze(usNummer) },
      {
        deutscheNummer: ["This is Anna Schmidt's AI assistant. A technical error has occurred, please call again later."],
        usNummer: ["This is Bob Example's AI assistant. A technical error has occurred, please call again later."],
      },
    );
  });
});

test("Ein Name mit Umlauten kommt in der Ansage richtig an, und die Antwort an Telnyx ist nicht abgeschnitten", { timeout: ZEITGRENZE_MS }, async () => {
  await mitHermes({ inhaberUsNummer: "Jörg Müller" }, async (srv) => {
    const texml = await ansageBeiAusfallVonElevenLabs(srv, { to: US_NUMMER, callSid: "CAe2e02umlaut" });
    assert.match(texml, /This is Jörg Müller(?:'|&apos;)s AI assistant\..*<\/Say><Hangup\/><\/Response>$/);
  });
});
