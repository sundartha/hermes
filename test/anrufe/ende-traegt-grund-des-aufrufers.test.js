import assert from "node:assert/strict";
import { test, before } from "node:test";
import express from "express";

import { LEITUNGSPLATZ_ENTSCHEIDUNG } from "../../src/store.js";
import { schalteNebenkanaeleAb, EL_OUTBOUND_CONFIG, seedCall, seedState } from "../helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makePgStore, makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { vorspannDiAttrappe, vorspannKonfig, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const KUNDE = "t_ende_grund_kunde";
const ABSENDER = "+491700006759";
const ZIEL = "+491711236759";
const HTTP_SERVICE_UNAVAILABLE = 503;
const GRUND_LOG = "[anrufe] Fehlergrund schreiben fehlgeschlagen call=";

const GRUND_GESPERRT_SQL = `CREATE OR REPLACE FUNCTION grund_gesperrt() RETURNS trigger AS $$ BEGIN
  IF NEW.failure_reason IS DISTINCT FROM OLD.failure_reason AND NEW.status = OLD.status THEN RAISE EXCEPTION 'grund gesperrt'; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER grund_gesperrt BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION grund_gesperrt()`;

let makeCallRoutes;

schalteNebenkanaeleAb();

before(async () => {
  ({ makeCallRoutes } = await import("../../src/routes/api-calls.ts"));
});

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueInstanz(db, baue = makePgStore) {
  const store = baue(runnerFuer(db));
  await store.init();
  return store;
}

async function datenbankMitKunde() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await neueInstanz(db);
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  return db;
}

async function angelegt(store) {
  const call = store.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await store.persistCall(call.id);
  return call;
}

async function zeileVon(db, callId) {
  await setzeKontext(db, KUNDE);
  const { rows } = await db.query("SELECT status, failure_reason FROM call WHERE id = $1", [callId]);
  return rows[0];
}

test("Ende-Grund: B beendet ohne Grund einen Anruf, dessen Grund A bestaetigt geschrieben hat, und mit Grund einen Anruf, dessen Grund-Schreiben abgelehnt wurde", async () => {
  const db = await datenbankMitKunde();
  const a = await neueInstanz(db);
  const b = await neueInstanz(db);
  const besetzt = await angelegt(a);
  await b.leseCall(besetzt.id);
  await a.recordFailureReason(besetzt.id, "busy");
  await b.endCallRecord(besetzt.id, "failed");
  assert.deepEqual(await zeileVon(db, besetzt.id), { status: "failed", failure_reason: "busy" });

  const unbeantwortet = await angelegt(a);
  await b.leseCall(unbeantwortet.id);
  await db.exec(GRUND_GESPERRT_SQL);
  await assert.rejects(async () => a.recordFailureReason(unbeantwortet.id, "no-answer"), /grund gesperrt/);
  await b.endCallRecord(unbeantwortet.id, "failed", { grund: "no-answer" });
  assert.deepEqual(
    await zeileVon(db, unbeantwortet.id),
    { status: "failed", failure_reason: "no-answer" },
    "der Grund, den der beendende Ablauf als Argument nennt, steht im selben Statement wie das Ende auf der Zeile",
  );
});

function konfig() {
  return withConfigNamespaces({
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
    ...vorspannKonfig([KUNDE], EL_OUTBOUND_CONFIG),
    telnyxAssistant: { enabled: false },
    telnyxElevenLabs: {},
    voiceEngine: "budget",
    publicUrl: "http://127.0.0.1:1",
  });
}

const KONTEXT = Object.freeze({
  tenantId: KUNDE,
  requestedBy: "owner",
  fromNumber: ABSENDER,
  outboundProvider: "telnyx",
  numberRecord: { e164: ABSENDER, tenantId: KUNDE, providerAgentPhoneNumberId: "phnum_ende_grund" },
  maxDur: 300,
  reserveCents: 100,
  context: null,
});

function gatesOhneAnrufzeile(echt) {
  return mitSperreGelesen(
    Object.assign(echt, {
      countOutboundCallsSince: () => 0,
      tenantPrivateNumber: () => null,
      tenantGeo: () => ({ country: "DE" }),
      load: () => ({
        numbers: [vorspannSeedNummer({ tenantId: KUNDE, nummer: ABSENDER, registrierung: "phnum_ende_grund" })],
      }),
      numberRecordByE164: async (e164) => ({ e164, tenantId: KUNDE, providerAgentPhoneNumberId: "phnum_ende_grund" }),
      kycReached: () => true,
      tenantContext: () => ({ ownerName: "Alice", settings: { allowResearch: false } }),
      resolveProfile: () => ({
        unrestricted: true,
        allowedCountryCodes: null,
        maxCallsPerHour: null,
        allowedNumbers: [],
        allowConsult: false,
        allowLookup: false,
      }),
      tenantInactive: () => false,
      billingHoldActive: () => null,
      tenantActiveSubscriber: () => true,
      tenantSubscription: () => ({}),
      planMinutesExceeded: () => false,
      budgetExceeded: () => false,
      tryReserveOutboundBudget: () => true,
      tenantBudgetSnapshot: () => ({ capCents: 1000, spentCents: 350, remainingCents: 650 }),
      reserveExceedsBudget: () => true,
      claimPlatformSpendWarning: () => null,
      activeCallsFor: () => [],
      activeCallsForSql: async () => [],
      releaseOutboundReserveCents: () => true,
      anrufpauseGelesen: async () => false,
    }),
  );
}

const volleLeitungsplaetze = {
  pruefenAusgehend: async () => LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL,
  belegenAusgehend: async () => ({ entscheidung: LEITUNGSPLATZ_ENTSCHEIDUNG.ANBIETER_VOLL }),
  belegenWartend: async () => LEITUNGSPLATZ_ENTSCHEIDUNG.FREI,
  freigeben: () => {},
};

async function postMitNichtErreichbarerWarteschlange(store) {
  const abgerechnet = [];
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...vorspannDiAttrappe(),
      store,
      leitungsplaetze: volleLeitungsplaetze,
      config: konfig(),
      audit: () => {},
      outboundGates: [{ name: "kontext", run: (ctx) => Object.assign(ctx, KONTEXT) && null }],
      callQuotaDenial: async () => null,
      voiceControl: () => ({}),
      terminateAndBillCall: async ({ persistEnd, bill }) => {
        await persistEnd();
        await bill();
      },
      hangUpAction: () => null,
      billThunk: (_finish, _store, callId) => () => abgerechnet.push(callId),
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      anrufstart: { einreihen: async () => false },
      tenant: { requestTenant: () => KUNDE, requireTenant: () => KUNDE, tenantOwnsCall: () => true },
      consultDelivery: { waitForEvent: async () => ({}) },
      internalIdentity: () => null,
      OWNER_ID: "owner",
    }),
  );
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: ZIEL, objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren") }),
    });
    return { status: antwort.status, body: await antwort.json(), abgerechnet };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("Ende-Grund: POST /api/calls bricht ohne Anbieter mit 503 ab und das Grund-Schreiben wird abgelehnt, die Zeile endet failed mit dem not-placed-Grund und ist abgerechnet", async (t) => {
  const fehlerzeilen = [];
  t.mock.method(console, "error", (...teile) => fehlerzeilen.push(teile.join(" ")));
  const db = await datenbankMitKunde();
  const store = gatesOhneAnrufzeile(await neueInstanz(db, makePgStoreMitSperre));
  await db.exec(GRUND_GESPERRT_SQL);
  const ergebnis = await postMitNichtErreichbarerWarteschlange(store);
  assert.equal(ergebnis.status, HTTP_SERVICE_UNAVAILABLE, JSON.stringify(ergebnis.body));
  const [callId] = ergebnis.abgerechnet;
  assert.deepEqual(ergebnis.abgerechnet, [callId]);
  assert.deepEqual(await zeileVon(db, callId), { status: "failed", failure_reason: "not-placed:warteschlange" });
  assert.ok(fehlerzeilen.includes(`${GRUND_LOG}${callId}: grund gesperrt`), fehlerzeilen.join("\n"));
});

const HOECHSTDAUER_S = 2;
const KAPPUNG_ZEITGRENZE_MS = 120_000;
const KAPPUNGSGRUND = "max-duration-cap";
const GEKAPPTER_ANRUF = "call_ende_grund_kappung";
const ANGENOMMEN_AM = "2026-01-01T00:00:00.000Z";
const GEKAPPT_AM = "2026-01-01T00:00:02.000Z";
const GRUND_GESPERRT_ANWEISUNGEN = GRUND_GESPERRT_SQL.split(/;\s*(?=CREATE TRIGGER)/).map((text) => ({ text, werte: [] }));

test("Ende-Grund: der Fristen-Lauf kappt einen angenommenen Anruf an der Hoechstdauer und das Grund-Schreiben wird abgelehnt, die Zeile endet mit der gekappten Endezeit und max-duration-cap", { timeout: KAPPUNG_ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufPglite({
    env: { FRISTEN_TAKT_MS: "40" },
    seed: seedState({ calls: [seedCall({ id: GEKAPPTER_ANRUF, answeredAt: ANGENOMMEN_AM, maxDurationS: HOECHSTDAUER_S })] }),
    vorStart: GRUND_GESPERRT_ANWEISUNGEN,
  });
  t.after(() => srv.stop());
  const zeile = await srv.warteBis(t, async () => {
    const { rows } = await srv.sql("SELECT status, failure_reason, ended_at FROM call WHERE id = $1", [GEKAPPTER_ANRUF]);
    return rows[0]?.status !== "active" && rows[0];
  });
  assert.notEqual(zeile.status, "active");
  assert.ok(srv.stdout.includes(`${GRUND_LOG}${GEKAPPTER_ANRUF}: grund gesperrt`), "das einzelne Schreiben des Kappungsgrunds wurde abgelehnt");
  assert.equal(
    new Date(zeile.ended_at).toISOString(),
    GEKAPPT_AM,
    "die Zeile endet mit der gekappten Endezeit, nicht mit der Uhrzeit des Schreibens",
  );
  assert.equal(
    zeile.failure_reason,
    KAPPUNGSGRUND,
    "der Kappungsgrund steht im selben Statement wie das Ende mit Endezeit auf der Zeile, auch wenn sein einzelnes Schreiben abgelehnt wurde",
  );
});
