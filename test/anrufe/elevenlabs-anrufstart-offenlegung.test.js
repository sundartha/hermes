import assert from "node:assert/strict";
import test from "node:test";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import { LOCALES } from "../../src/i18n/locales.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import {
  TELNYX_TEST_PEER_NUMBER,
  seedState,
} from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const HTTP_OK = 200;

const TENANT_A_REGISTRIERUNG = "phnum_tenant_a_test";
const OBJECTIVE = "Termin am Donnerstag vereinbaren (EL-START)";
const TENANT_A = "tenant-a";
const SUBJECT_A = "sub-a";
const NUMBER_A = "+4915005559002";

const RESULT_POLL_MS = "150";

function seedTenantA({
  kycLevel = "card",
  ownerName = "Alice A",
  status = "active",
} = {}) {
  return seedState({
    tenants: [
      { id: BOOTSTRAP_TENANT_ID, status: "active" },
      {
        id: TENANT_A,
        status,
        idpSubject: SUBJECT_A,
        ...(ownerName ? { ownerName } : {}),
        ...(kycLevel ? { kycLevel } : {}),
        ...kontingentSaat(),
      },
    ],
    numbers: [
      {
        id: "num_a",
        e164: NUMBER_A,
        tenantId: TENANT_A,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
        providerAgentPhoneNumberId: TENANT_A_REGISTRIERUNG,
      },
    ],
    profiles: { [TENANT_A]: { maxCallsPerHour: null } },
  });
}

function placeCall(srv, identity, auftrag = {}) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(identity ? { "X-Internal-Identity": identity } : {}),
    },
    body: JSON.stringify({ to: TELNYX_TEST_PEER_NUMBER, objective: OBJECTIVE, opening_sentence: satzAusAuftrag(OBJECTIVE, auftrag.language), ...auftrag }),
  });
}

const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_INBOUND_TENANT_IDS: `${BOOTSTRAP_TENANT_ID},${TENANT_A}`,
  ELEVENLABS_RESULT_POLL_MS: RESULT_POLL_MS,
});

async function withVorspann(options, run) {
  const srv = await starteHermesAufTestdatenbank({
    env: { ...VORSPANN_ENV, ...options.env },
    seed: options.seed,
    ownerNumber: options.ownerNumber,
  });
  try {
    return await run({ srv });
  } finally {
    await srv.stop();
  }
}

async function vorspannInit(srv, identity, auftrag = {}) {
  const res = await placeCall(srv, identity, auftrag);
  const antwort = await res.text();
  assert.equal(res.status, HTTP_OK, `Vorbedingung: der Anruf muss ueberhaupt starten: ${antwort}`);
  assert.ok(srv.vorspannAttrappe.pfade.includes("/v2/calls"), "Vorbedingung: der Vorspann-Anruf wurde gewaehlt");
  return initInhaltAufTestdatenbank(srv, { callId: JSON.parse(antwort).callId });
}

const ownCalls = async (srv) => (await srv.leseSpeicher()).calls.filter((call) => call.goal === OBJECTIVE);

const MULTI = { MULTI_TENANT: "true" };

const KI_HINWEIS_VOR_NAME = {
  de: "ich bin der KI-Assistent von",
  en: "I am the AI assistant of",
  fr: "je suis l'assistant IA de",
};
const OWNER_NAME_BLANK = "   ";

test("EL-START T5 (d): der Offenlegungssatz haengt an keiner Variablen ohne Default - blanker Auftraggeber-Name, Satz bleibt vollstaendig (Artikel 50 EU AI Act)", async (ctx) => {
  await withVorspann(
    { env: MULTI, seed: seedTenantA({ ownerName: OWNER_NAME_BLANK }) },
    async ({ srv }) => {
      const inhalt = await vorspannInit(srv, SUBJECT_A);
      const variablen = inhalt.dynamic_variables;

      await ctx.test("owner_name geht als nicht-leerer String an den Anbieter", () => {
        assert.equal(typeof variablen.owner_name, "string", "owner_name fehlt ganz");
        assert.ok(
          variablen.owner_name.trim().length > 0,
          `owner_name=${JSON.stringify(variablen.owner_name)} - der Traeger der Offenlegung geht text-abgesichert raus und faellt bei blankem Namen auf DISCLOSURE_OWNER_FALLBACK_EN (dynamicVariables, src/elevenlabs/outbound.ts)`,
        );
      });

      await ctx.test("der daraus gerenderte Offenlegungssatz steht vollstaendig am Anfang", () => {
        const sprache = inhalt.conversation_config_override.agent.language;
        assert.ok(LOCALES[sprache], `unbekannte Anruf-Sprache ${JSON.stringify(sprache)}`);
        assert.equal(inhalt.conversation_config_override.agent.first_message, "", "nach dem Vorspann ist die erste Nachricht des Agenten leer");
        const pflichtsatz = `${KI_HINWEIS_VOR_NAME[sprache]} ${LOCALES[sprache].disclosureOwnerFallback}`;
        assert.ok(
          variablen.eroeffnung_gesagt.includes(pflichtsatz),
          `was der Anbieter aus den uebergebenen Variablen spricht, enthaelt nicht den vollstaendigen KI-Satz mit eingesetztem Default: "${variablen.eroeffnung_gesagt}"`,
        );
      });
    },
  );
});

test("EL-START T11 (Thema A): opening_line reist geprueft an den Anbieter UND liegt am Datensatz", async () => {
  await withVorspann(
    { env: MULTI, seed: seedTenantA() },
    async ({ srv }) => {
      const variablen = (await vorspannInit(srv, SUBJECT_A)).dynamic_variables;

      const erwartet = `Es geht um Folgendes: ${OBJECTIVE}.`;
      assert.equal(variablen.opening_line, `es geht um Folgendes: ${OBJECTIVE}.`);

      const call = (await ownCalls(srv))[0];
      assert.ok(call, "der Call-Datensatz existiert");
      assert.equal(call.openingLine, erwartet);
      assert.ok(!call.openingLine.includes("?"), "Dritt-Anruf: der gespeicherte Wert traegt keine Schlussfrage");
    },
  );
});
