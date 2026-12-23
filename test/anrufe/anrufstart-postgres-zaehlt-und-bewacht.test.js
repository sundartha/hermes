import assert from "node:assert/strict";
import http from "node:http";
import { before, test } from "node:test";

import express from "express";
import { config as globaleKonfig } from "../../src/config.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { EL_OUTBOUND_CONFIG } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, bisDatenbankRuhig, makePgTestStore } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannDiAttrappe, vorspannKonfig, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";

const TENANT = BOOTSTRAP_TENANT_ID;
const VON = "+491700008388";
const ZIEL = "+4917112348388";
const HTTP_OK = 200;

globaleKonfig.voice.elevenLabsOutbound.agentId = "agent_8388";

let makeCallRoutes;

before(async () => {
  ({ makeCallRoutes } = await import("../../src/anrufe/routen/api-calls.ts"));
});

const routenKonfig = () =>
  withConfigNamespaces({
    outboundFrozen: false,
    assistantContextEnabled: false,
    paymentEnabled: false,
    platformSpendCapCents: 800,
    allowedCountryCodes: ["+49"],
    maxCallsPerHour: 100,
    perTargetWindowMs: 3600000,
    perTargetCallCap: 100,
    multiTenant: false,
    diagnosticRetentionDays: 0,
    ownerSelfCallEnabled: false,
    ownerSelfCallTenantIds: [],
    ...vorspannKonfig([TENANT], EL_OUTBOUND_CONFIG),
    telnyxElevenLabs: {},
    telnyxAssistant: { enabled: false },
    voiceEngine: "budget",
    publicUrl: "http://127.0.0.1:1",
  });

const freieGates = [
  {
    name: "freie-fahrt",
    run: (ctx) => {
      Object.assign(ctx, {
        tenantId: TENANT,
        fromNumber: VON,
        outboundProvider: "telnyx",
        reserveCents: 60,
        maxDur: 60,
        requestedBy: "test",
      });
      return null;
    },
  },
];

function anrufApp(store) {
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...vorspannDiAttrappe(),
      store: Object.assign(Object.create(store), {
        numberRecordByE164: async (e164) => ({ e164, tenantId: TENANT, providerAgentPhoneNumberId: "phnum_8388" }),
        load: () => ({ ...store.load(), numbers: [vorspannSeedNummer({ tenantId: TENANT, nummer: VON, registrierung: "phnum_8388" })] }),
      }),
      mitAnrufSperre: undefined,
      leitungsplaetze: {
        pruefenAusgehend: async () => "frei",
        belegenAusgehend: async () => ({ entscheidung: "frei" }),
        belegenWartend: async () => "frei",
        freigeben: () => {},
      },
      config: routenKonfig(),
      audit: () => {},
      outboundGates: freieGates,
      callQuotaDenial: () => null,
      voiceControl: () => ({ originateCall: async () => ({ sid: "sid_8388" }), endCall: async () => {} }),
      originateElevenLabsCall: async () => {},
      terminateAndBillCall: async () => {},
      hangUpAction: () => null,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      tenant: { requestTenant: () => TENANT, requireTenant: () => TENANT, tenantOwnsCall: () => true },
      consultDelivery: { waitForEvent: async () => ({}) },
      internalIdentity: () => null,
      OWNER_ID: "owner",
    }),
  );
  return app;
}

function lauschen(app) {
  const server = http.createServer(app);
  return new Promise((fertig) => server.listen(0, "127.0.0.1", () => fertig({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

const schliessen = (server) => new Promise((fertig) => server.close(fertig));

async function anrufStarten(url) {
  const antwort = await abrufMitFrist(`${url}/api/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: ZIEL, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, text);
  return JSON.parse(text);
}

const bewachteIds = (store) => store.bewachteAnrufe().map((call) => call.id);

async function gezaehlteAnrufe(store, runner) {
  await bisDatenbankRuhig(runner);
  return (await store.usageOf(TENANT)).calls;
}

test("POST /api/calls auf Postgres: ein neu gestarteter Anruf zaehlt fuer den Mandanten und wird bewacht", async () => {
  const { store, runner } = await makePgTestStore();
  const vorher = (await store.usageOf(TENANT)).calls ?? 0;
  const { server, url } = await lauschen(anrufApp(store));
  try {
    const body = await anrufStarten(url);
    assert.equal(body.deduplicated, false);
    assert.equal((await gezaehlteAnrufe(store, runner)), vorher + 1, "der gestartete Anruf fehlt in usage.calls des Mandanten");
    assert.equal(store.anrufHierBewacht(body.callId), true, "der gestartete Anruf wird nicht bewacht (Fristen-Lauf sieht ihn nicht)");
    assert.ok(bewachteIds(store).includes(body.callId), "der gestartete Anruf fehlt in bewachteAnrufe()");
  } finally {
    await schliessen(server);
  }
});

test("POST /api/calls auf Postgres: eine Dublette an dieselbe Nummer zaehlt nicht noch einmal und bewacht keinen zweiten Anruf", async () => {
  const { store, runner } = await makePgTestStore();
  const { server, url } = await lauschen(anrufApp(store));
  try {
    const erster = await anrufStarten(url);
    const zaehlerNachErstem = await gezaehlteAnrufe(store, runner);
    const bewachtNachErstem = bewachteIds(store);
    const zweiter = await anrufStarten(url);
    assert.equal(zweiter.deduplicated, true);
    assert.equal(zweiter.callId, erster.callId);
    assert.equal((await gezaehlteAnrufe(store, runner)), zaehlerNachErstem, "eine Dublette darf usage.calls nicht erhoehen");
    assert.deepEqual(bewachteIds(store), bewachtNachErstem, "eine Dublette darf keinen weiteren Anruf in die Wache eintragen");
  } finally {
    await schliessen(server);
  }
});
