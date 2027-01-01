import assert from "node:assert/strict";
import test from "node:test";

import express from "express";
import { makeCallRoutes } from "../../src/anrufe/routen/api-calls.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { EL_OUTBOUND_CONFIG } from "../helpers.js";
import { makePgTestStore } from "../pg-helpers.js";
import { legeMandantAn } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeLeitungsplaetze } from "../gemeinsam/leitungsplaetze-im-speicher.js";
import { anrufeSql, mitHermesAufPostgres, neueAnrufe, postgresVorhanden } from "./hermes-mit-postgres.js";
import { vorspannDiAttrappe, vorspannKonfig } from "../gemeinsam/vorspann-fahrzeug.js";
import { makeTelnyxSigner, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 120_000;
const HTTP_FORBIDDEN = 403;
const HTTP_UNAVAILABLE = 503;
const AUFTRAG = "Tisch fuer zwei reservieren (Vorpruefung)";
const RESERVE_CENTS = 60;
const EL_PLAETZE = 4;
const TELNYX_PLAETZE = 90;
const PLATZ_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  VALUES ($1, 'elevenlabs', $2, now() + interval '1 hour')`;
const SPERRE_NEHMEN_SQL = "SELECT pg_advisory_lock(2665, 1)";
const SPERRE_GEBEN_SQL = "SELECT pg_advisory_unlock(2665, 1)";
const ANRUF_ANZAHL_SQL = "SELECT count(*)::int AS anzahl FROM call";
const PLATZ_DEFEKT_SQL = `CREATE OR REPLACE FUNCTION platz_defekt() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION 'Datenbank antwortet nicht'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER platz_defekt BEFORE INSERT ON leitungsplatz FOR EACH ROW EXECUTE FUNCTION platz_defekt()`;
const WAHL_PFAD = "/v2/calls";
const ziel = (nummer) => `+4915112340${String(nummer).padStart(3, "0")}`;

async function fuelleElevenLabsPlaetze(sql) {
  for (let index = 0; index < EL_PLAETZE; index += 1) await sql(PLATZ_SQL, [`voll_${index}`, `t_voll_${index}`]);
}

async function mitVorspannWeg(t, env, lauf) {
  const attrappe = await starteAttrappe();
  t.after(() => attrappe.close());
  const vorspann = vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "vp" });
  const starts = () => attrappe.pfade.filter((pfad) => pfad === WAHL_PFAD);
  return mitHermesAufPostgres(t, { env: { ...vorspann, ...env }, aenderungen: true }, (umgebung) => lauf({ ...umgebung, anbieter: { starts } }));
}

const rufeAnWartend = (srv) =>
  abrufMitFrist(
    `${srv.localUrl}/api/calls`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: ziel(1), objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG) }),
    },
  );

test("B3: bei OUTBOUND_FROZEN und voller Plattform antwortet POST /api/calls 403 frozen statt 503 ausgelastet", async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitVorspannWeg(t, { OUTBOUND_FROZEN: "true" }, async ({ srv, anbieter, sql }) => {
    await fuelleElevenLabsPlaetze(sql);
    const antwort = await neueAnrufe().rufeAn(srv);
    assert.equal(antwort.status, HTTP_FORBIDDEN);
    assert.equal((await antwort.json()).reason, "frozen");
    assert.equal(anbieter.starts().length, 0);
  });
});

test("S14: antwortet die Datenbank nicht, weist POST /api/calls mit 503 ausgelastet ab, legt keinen Anruf an und startet nichts beim Anbieter", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitVorspannWeg(t, {}, async ({ srv, anbieter, sql, aenderungen }) => {
    await sql(SPERRE_NEHMEN_SQL);
    try {
      const antwort = await rufeAnWartend(srv);
      assert.equal(antwort.status, HTTP_UNAVAILABLE);
      assert.equal((await antwort.json()).reason, "ausgelastet");
      assert.equal(anbieter.starts().length, 0);
      assert.equal((await sql(ANRUF_ANZAHL_SQL)).rows[0].anzahl, 0);
    } finally {
      await sql(SPERRE_GEBEN_SQL);
    }
    const spaeter = await neueAnrufe().rufeAn(srv);
    assert.equal(spaeter.status, HTTP_OK);
    assert.equal((await anrufeSql(sql, 1, { t, aenderungen })).length, 1);
  });
});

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
  ...vorspannKonfig(["T"], EL_OUTBOUND_CONFIG),
  telnyxElevenLabs: {},
  telnyxAssistant: { enabled: false },
  voiceEngine: "budget",
  publicUrl: "http://127.0.0.1:1",
});

const BUDGET_ALT = {
  PRECALL_BRIEFING_ENABLED: "false",
  ASSISTANT_CONTEXT_ENABLED: "false",
  IN_CALL_CONSULT_ENABLED: "false",
  CONSULT_ENABLED: "false",
  METRICS_ENABLED: "false",
};

const vorbereitungsTor = {
  name: "vorbereitung",
  run(ctx) {
    Object.assign(ctx, {
      tenantId: "T",
      fromNumber: "+491700000000",
      outboundProvider: "telnyx",
      reserveCents: RESERVE_CENTS,
      maxDur: 60,
      requestedBy: "test",
    });
    return null;
  },
};

async function starteRoute(leitungsplaetze) {
  Object.assign(process.env, BUDGET_ALT);
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, "T");
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...vorspannDiAttrappe(),
      store: { ...store, numberRecordByE164: async (e164) => ({ e164, tenantId: "T", providerAgentPhoneNumberId: "phnum_vp" }) },
      leitungsplaetze,
      config: routenConfig,
      audit: () => {},
      outboundGates: [vorbereitungsTor],
      callQuotaDenial: () => null,
      voiceControl: () => ({ originateCall: async () => ({ sid: "sid_vorpruefung" }), endCall: async () => {} }),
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
    const laufend = app.listen(0, "127.0.0.1", () => resolve(laufend));
  });
  const url = `http://127.0.0.1:${server.address().port}/api/calls`;
  const post = async (to) => {
    const res = await abrufMitFrist(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG) }),
    });
    return { status: res.status, body: await res.json() };
  };
  return { post, db, stop: () => new Promise((fertig) => server.close(fertig)) };
}

async function mitRoute(lauf) {
  const platz = makeLeitungsplaetze();
  const route = await starteRoute(platz);
  try {
    await lauf({ route, platz });
  } finally {
    await route.stop();
  }
}

async function belegeAllePlaetze(platz) {
  for (let index = 0; index < TELNYX_PLAETZE; index += 1)
    await platz.belegenAusgehend({ callId: `vorbelegt_${index}`, tenantId: "x", weg: "telnyx" });
}

test("T2: Scheitert das Belegen einer Leitung, gilt im Zweifel ausgelastet: 503, und kein Anruf entsteht", async (t) => {
  t.mock.method(console, "error", () => {});
  await mitRoute(async ({ route }) => {
    await route.db.exec(PLATZ_DEFEKT_SQL);
    const abgelehnt = await route.post(ziel(1));
    assert.equal(abgelehnt.status, HTTP_UNAVAILABLE);
    assert.deepEqual(abgelehnt.body, { error: "ausgelastet", reason: "ausgelastet" });
    const { rows } = await route.db.query(ANRUF_ANZAHL_SQL);
    assert.deepEqual(rows, [{ anzahl: 0 }]);
  });
});

test("B6: dasselbe laufende Ziel bei voller Plattform meldet 200 deduplicated", async () => {
  await mitRoute(async ({ route, platz }) => {
    const erster = await route.post(ziel(1));
    assert.equal(erster.status, HTTP_OK);
    await belegeAllePlaetze(platz);
    const wieder = await route.post(ziel(1));
    assert.equal(wieder.status, HTTP_OK);
    assert.equal(wieder.body.deduplicated, true);
    assert.equal(wieder.body.callId, erster.body.callId);
  });
});
