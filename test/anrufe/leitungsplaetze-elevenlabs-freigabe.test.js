import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import express from "express";
import { makeLeitungsplaetze } from "../../src/store.js";
import { makeCallRoutes } from "../../src/anrufe/routen/api-calls.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makePgTestStore, legeMandantAn, starteHermesAufPglite } from "../pg-helpers.js";
import { seedState, EL_OUTBOUND_BOOT_ENV, EL_OUTBOUND_CONFIG } from "../helpers.js";
import { elVon, setzeVorAuflegenHaken } from "./el-bein-attrappe.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannDiAttrappe, vorspannKonfig, vorspannMandantenUmgebung, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";

const HTTP_OK = 200;
const HTTP_UNAVAILABLE = 503;
const ZEITGRENZE_MS = 120_000;
const AUFTRAG = "Tisch fuer zwei reservieren (EL-Freigabe)";
const EL_PLAETZE_NUTZBAR = 4;
const KUNDEN = EL_PLAETZE_NUTZBAR + 1;
const EL_ENV = Object.freeze({
  ...EL_OUTBOUND_BOOT_ENV,
  ELEVENLABS_AGENT_ID: "agent_elf",
  ELEVENLABS_API_KEY: "el-elf-schluessel",
  ELEVENLABS_RESULT_POLL_MS: "60000",
});

const kundeVon = (index) => `t_elf_${index}`;
const zielVon = (nummer) => `+1202555${String(6000 + nummer).padStart(4, "0")}`;

const LAUFENDER_ANRUF_MS = (9 * 60 + 5) * 1000;

function laufenderAnruf(kunde) {
  const beginn = new Date(Date.now() - LAUFENDER_ANRUF_MS).toISOString();
  return {
    id: "call_elf_laufend",
    direction: "outbound",
    status: "active",
    tenantId: kunde,
    from: "+12025553000",
    to: "+4915112340002",
    goal: "Laufender Anruf (EL-Freigabe)",
    startedAt: beginn,
    answeredAt: beginn,
    maxDurationS: 1800,
  };
}

function seedKunden(verbrauchtJeKunde = {}) {
  const indizes = Array.from({ length: KUNDEN }, (_, index) => index);
  const seed = seedState({
    calls: Object.keys(verbrauchtJeKunde).map((index) => laufenderAnruf(kundeVon(index))),
    tenants: indizes.map((index) => ({
      id: kundeVon(index),
      status: "active",
      kycLevel: "card",
      ownerName: "Eve Example",
      country: "US",
      ...kontingentSaat(),
    })),
    numbers: indizes.map((index) => ({
      id: `num_elf_${index}`,
      e164: `+1202555${String(3000 + index).padStart(4, "0")}`,
      tenantId: kundeVon(index),
      provider: "telnyx",
      status: "active",
      providerNumberId: null,
      providerAgentPhoneNumberId: `phnum_elf_${index}`,
    })),
    profiles: Object.fromEntries(indizes.map((index) => [kundeVon(index), { maxCallsPerHour: 100 }])),
  });
  seed.usage = Object.fromEntries(Object.entries(verbrauchtJeKunde).map(([index, costCents]) => [kundeVon(index), { costCents }]));
  return seed;
}

async function rufeAn(srv, index, nummer) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Tenant": kundeVon(index) },
    body: JSON.stringify({ to: zielVon(nummer), objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG) }),
  });
  return { status: res.status, body: await res.json() };
}

async function fuelleElPlaetze(srv, { nachErstem = async () => {} } = {}) {
  for (let index = 0; index < EL_PLAETZE_NUTZBAR; index += 1) {
    assert.equal((await rufeAn(srv, index, index + 1)).status, HTTP_OK, `Anruf ${index + 1} muss angenommen werden`);
    if (index === 0) await nachErstem();
  }
}

async function assertWartet(srv, nummer) {
  const antwort = await rufeAn(srv, KUNDEN - 1, nummer);
  assert.equal(antwort.status, HTTP_OK);
  assert.equal(antwort.body.status, "dialing");
  assert.equal(antwort.body.deduplicated, false);
  const { calls } = await srv.leseSpeicher();
  const wartend = calls.find((call) => call.id === antwort.body.callId);
  assert.equal(wartend.status, "active");
  assert.equal(wartend.callControlId, null, "bei belegten Plaetzen wird nicht gewaehlt");
  return antwort.body.callId;
}

async function aufDemElWeg(t, { env = {}, seed }, lauf) {
  const kunden = Array.from({ length: KUNDEN }, (_, index) => kundeVon(index));
  const srv = await starteHermesAufPglite({ env: { ...EL_ENV, ...vorspannMandantenUmgebung(kunden), ...env }, seed });
  const auflegen = new EventEmitter();
  setzeVorAuflegenHaken(async () => auflegen.emit("aenderung", "auflegen"));
  t.after(() => setzeVorAuflegenHaken(async () => {}));
  const anbieter = {
    auflegen,
    beendetGespraech: (callId) => {
      assert.ok(callId, "ohne Anruf-ID laesst sich das Beenden keinem Anruf zuordnen");
      return srv.vorspannAttrappe.anfragen.some((a) => a.methode === "POST" && a.pfad === `/v2/calls/${elVon(callId)}/actions/hangup`);
    },
  };
  try {
    return await lauf({ srv, anbieter });
  } finally {
    await srv.stop();
  }
}

test("S17: cancel_call bei einem ElevenLabs-Anruf mit laufendem Gespraech gibt den Platz nach dem Auflegen am Telnyx-Bein frei", { timeout: ZEITGRENZE_MS }, async (t) => {
  await aufDemElWeg(t, { env: { ELEVENLABS_RESULT_POLL_MS: "100" }, seed: seedKunden() }, async ({ srv }) => {
    await fuelleElPlaetze(srv);
    const wartendeId = await assertWartet(srv, 900);
    const { calls } = await srv.leseSpeicher();
    const erster = calls.find((call) => call.tenantId === kundeVon(0));
    await initInhaltAufPglite(srv, { callId: erster.id, agentId: EL_ENV.ELEVENLABS_AGENT_ID });
    const abbruch = await abrufMitFrist(`${srv.localUrl}/api/calls/${erster.id}/cancel`, {
      method: "POST",
      headers: { "X-Internal-Tenant": erster.tenantId },
    });
    assert.equal(abbruch.status, HTTP_OK);
    const antwort = await abbruch.json();
    assert.equal(antwort.status, "cancelled");
    assert.equal("line_hangup_confirmed" in antwort, false);
    await srv.warteBis(t, async () => {
      const { calls } = await srv.leseSpeicher();
      return calls.find((call) => call.id === erster.id).status === "cancelled";
    });
    const gewaehlt = await srv.warteBis(t, async () => {
      const stand = await srv.leseSpeicher();
      return Boolean(stand.calls.find((call) => call.id === wartendeId).callControlId) && stand;
    });
    assert.equal(gewaehlt.calls.find((call) => call.id === wartendeId).status, "active");
  });
});

const EL_ABLAUF_S = 600;
const PUFFER_S = 120;
const LANGE_DAUER_S = 1800;
const ABLAUF_S = EL_ABLAUF_S + PUFFER_S;
const SPIELRAUM_S = 60;
const EL_PLAETZE_SQL = `SELECT extract(epoch FROM ablauf_um - now())::float AS rest_s FROM leitungsplatz
  WHERE anbieter = 'elevenlabs' AND richtung = 'ausgehend'`;
const ZEIT_VERGEHT_SQL = "UPDATE leitungsplatz SET ablauf_um = ablauf_um - make_interval(secs => $1)";

const S19_MANDANTEN = 100;

const routenConfig = withConfigNamespaces({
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
  ...vorspannKonfig(Array.from({ length: S19_MANDANTEN }, (_, nummer) => `T_+49171123${String(4000 + nummer)}`), EL_OUTBOUND_CONFIG),
  telnyxElevenLabs: { voiceId: "voice_elf" },
  telnyxAssistant: { enabled: false },
  voiceEngine: "budget",
  publicUrl: "http://127.0.0.1:1",
});

async function starteElRoute(leitungsplaetze) {
  const { store: pgStore, db } = await makePgTestStore();
  const nummern = [];
  const store = {
    ...pgStore,
    numberRecordByE164: async (e164) => ({ e164, providerAgentPhoneNumberId: "phnum_elf" }),
    load: () => ({ ...pgStore.load(), numbers: nummern }),
  };
  const outboundGates = [
    {
      name: "test",
      run(ctx) {
        Object.assign(ctx, {
          tenantId: `T_${ctx.to}`,
          fromNumber: "+491700000000",
          outboundProvider: "telnyx",
          reserveCents: 0,
          maxDur: LANGE_DAUER_S,
          requestedBy: "test",
        });
        return null;
      },
    },
  ];
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...vorspannDiAttrappe(),
      store,
      leitungsplaetze,
      config: routenConfig,
      audit: () => {},
      outboundGates,
      callQuotaDenial: () => null,
      voiceControl: () => ({}),
      originateElevenLabsCall: async () => {},
      terminateAndBillCall: async () => {},
      hangUpAction: () => null,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      tenant: { requestTenant: () => "T", requireTenant: () => "T", tenantOwnsCall: () => true },
      consultDelivery: { waitForEvent: async () => ({}) },
      internalIdentity: () => null,
      OWNER_ID: "owner",
    }),
  );
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  const url = `http://127.0.0.1:${server.address().port}/api/calls`;
  const post = async (nummer) => {
    await legeMandantAn(pgStore, `T_+49171123${String(4000 + nummer)}`);
    nummern.push(vorspannSeedNummer({ tenantId: `T_+49171123${String(4000 + nummer)}`, nummer: "+491700000000", registrierung: "phnum_elf" }));
    const res = await abrufMitFrist(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: `+49171123${String(4000 + nummer)}`, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG) }),
    });
    return res.status;
  };
  const sql = (text, werte) => db.query(text, werte);
  return { post, sql, stop: () => new Promise((resolve) => server.close(resolve)) };
}

test("S19: der ElevenLabs-Platz eines Anrufs mit max_duration_s 1800 wird nach 600 s plus 120 s frei, nicht erst nach der Hoechstdauer", async () => {
  Object.assign(process.env, {
    PRECALL_BRIEFING_ENABLED: "false",
    ASSISTANT_CONTEXT_ENABLED: "false",
    IN_CALL_CONSULT_ENABLED: "false",
    CONSULT_ENABLED: "false",
    METRICS_ENABLED: "false",
  });
  const route = await starteElRoute(makeLeitungsplaetze());
  try {
    for (let nummer = 1; nummer <= EL_PLAETZE_NUTZBAR; nummer += 1)
      assert.equal(await route.post(nummer), HTTP_OK, `Anruf ${nummer} belegt einen Platz`);
    assert.equal(await route.post(EL_PLAETZE_NUTZBAR + 1), HTTP_UNAVAILABLE, "der fuenfte Anruf findet keinen Platz");
    const { rows } = await route.sql(EL_PLAETZE_SQL);
    assert.equal(rows.length, EL_PLAETZE_NUTZBAR, "jeder angenommene Anruf haelt einen ElevenLabs-Platz in der Tabelle");
    for (const { rest_s: restS } of rows)
      assert.ok(restS > ABLAUF_S - SPIELRAUM_S && restS <= ABLAUF_S, `Platz laeuft nach ${ABLAUF_S} s ab, nicht nach ${LANGE_DAUER_S} s (Rest ${restS} s)`);
    await route.sql(ZEIT_VERGEHT_SQL, [ABLAUF_S - SPIELRAUM_S]);
    assert.equal(await route.post(EL_PLAETZE_NUTZBAR + 2), HTTP_UNAVAILABLE, "kurz vor dem Ablauf sind alle Plaetze belegt");
    await route.sql(ZEIT_VERGEHT_SQL, [SPIELRAUM_S]);
    for (let nummer = 1; nummer <= EL_PLAETZE_NUTZBAR; nummer += 1)
      assert.equal(await route.post(10 + nummer), HTTP_OK, `zur Ablaufzeit ist Platz ${nummer} frei`);
    assert.equal(await route.post(20), HTTP_UNAVAILABLE, "und genau viermal belegt");
  } finally {
    await route.stop();
  }
});
