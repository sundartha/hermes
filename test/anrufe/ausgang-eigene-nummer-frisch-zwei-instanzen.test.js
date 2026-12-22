import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { makeLeitungsplaetze, zustandsFunktionen } from "../../src/store.js";
import { makeCallRoutes } from "../../src/routes/api-calls.ts";
import { makeOutboundGates } from "../../src/telephony/outbound-gates.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { EL_OUTBOUND_CONFIG } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannDiAttrappe, vorspannKonfig } from "../gemeinsam/vorspann-fahrzeug.js";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_UNAVAILABLE = 503;
const MANDANT = "t_ausgang_frisch";
const EIGENE_NUMMER = "+4930555000441";
const ZIEL = "+4915112345678";
const AUFTRAG = "Termin vereinbaren";
const NUMMERN_TABELLE = /\bFROM\s+number\b|\bJOIN\s+number\b/i;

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
    diagnosticRetentionDays: 30,
    ownerSelfCallEnabled: false,
    ownerSelfCallTenantIds: [],
    minutenJeTarif: { starter: 30, business: 120 },
    ...vorspannKonfig([MANDANT], EL_OUTBOUND_CONFIG),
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

async function instanz(db, nummernLesen = { an: true }) {
  const runner = {
    withClient: (fn) =>
      fn({
        query: async (text, params) => {
          if (!nummernLesen.an && NUMMERN_TABELLE.test(text)) throw new Error("number nicht lesbar");
          return db.query(text, params);
        },
        exec: (sql) => db.exec(sql),
      }),
  };
  const store = makePgStoreMitSperre(runner);
  Object.assign(store, zustandsFunktionen(store));
  await store.init();
  return store;
}

async function mandantAnlegen(db) {
  const { stripePlanSlug, stripeCurrentPeriodStart } = kontingentSaat();
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
  await db.query(
    `INSERT INTO tenant (id, status, idp_subject, owner_name, kyc_level, country, abo_zustand, stripe_plan_slug, stripe_current_period_start)
     VALUES ($1, 'active', $1, 'Eve Example', 'card', 'DE', 'aktiv', $2, $3)`,
    [MANDANT, stripePlanSlug, stripeCurrentPeriodStart],
  );
  await db.query("INSERT INTO profile (tenant_id, data) VALUES ($1, $2)", [MANDANT, { maxCallsPerHour: 100 }]);
}

async function datenbank() {
  Object.assign(process.env, BUDGET_ALT);
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(db);
  await mandantAnlegen(db);
  return db;
}

async function nummerAktivierenAufA(db) {
  const a = await instanz(db);
  a.load().numbers.push({
    id: "num_ausgang_frisch",
    tenantId: MANDANT,
    e164: EIGENE_NUMMER,
    provider: "telnyx",
    status: "active",
    providerNumberId: "pnum_ausgang_frisch",
    providerAgentPhoneNumberId: "phnum_ausgang_frisch",
    country: "DE",
    language: "de",
  });
  a.save();
  await a.drainFlushes();
  return a;
}

function nummerInKopie(store) {
  const eintrag = store.load().numbers.find((n) => n.tenantId === MANDANT);
  return eintrag?.e164;
}

async function nummerFreigebenAufA(a) {
  const nummer = a.load().numbers.find((n) => n.tenantId === MANDANT);
  Object.assign(nummer, { status: "released", e164: null });
  a.save();
  await a.drainFlushes();
}

function appAuf(store, { audit, anbieter }) {
  const { gates, callQuotaDenial } = makeOutboundGates({
    store,
    config: routenKonfig(),
    requestTenant: () => MANDANT,
    internalIdentity: () => null,
    OWNER_ID: "owner",
    TENANT_REJECT: "reject",
  });
  const di = vorspannDiAttrappe();
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...di,
      store,
      leitungsplaetze: makeLeitungsplaetze(),
      config: routenKonfig(),
      audit,
      outboundGates: gates,
      callQuotaDenial,
      voiceControl: () => ({
        originateCall: async (anfrage) => {
          anbieter.originate.push(anfrage);
          return { sid: "sid_ausgang_frisch" };
        },
        endCall: async () => {},
      }),
      originateElevenLabsCall: async (anfrage) => {
        anbieter.originate.push(anfrage);
      },
      vorspannAblauf: {
        ...di.vorspannAblauf,
        waehle: async (eingabe) => {
          anbieter.originate.push(eingabe);
          return di.vorspannAblauf.waehle(eingabe);
        },
      },
      terminateAndBillCall: async () => {},
      hangUpAction: () => null,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      tenant: { requestTenant: () => MANDANT, requireTenant: () => MANDANT, tenantOwnsCall: () => true },
      consultDelivery: { waitForEvent: async () => ({}) },
      internalIdentity: () => null,
      OWNER_ID: "owner",
    }),
  );
  return app;
}

async function placeCall(store) {
  const meldungen = [];
  const anbieter = { originate: [] };
  const app = appAuf(store, { audit: (aktion, _req, detail) => meldungen.push(`${aktion} ${detail}`), anbieter });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: ZIEL, objective: AUFTRAG, opening_sentence: `Es geht um Folgendes: ${AUFTRAG}.` }),
    });
    const body = await antwort.json();
    const call = body.callId ? await store.leseCall(body.callId) : null;
    return { status: antwort.status, body, call, meldungen, anbieterAufrufe: anbieter.originate.length };
  } finally {
    server.closeAllConnections();
    await new Promise((fertig) => server.close(fertig));
  }
}

async function ohneFehlerLog(arbeit) {
  const original = console.error;
  console.error = () => {};
  try {
    return await arbeit();
  } finally {
    console.error = original;
  }
}

test("Kriterium 3: B waehlt mit der Nummer, die A aktiviert hat, obwohl B sie nie in seiner Kopie hatte", async () => {
  const db = await datenbank();
  const b = await instanz(db);
  await nummerAktivierenAufA(db);

  const ergebnis = await placeCall(b);

  assert.equal(ergebnis.status, HTTP_OK, JSON.stringify(ergebnis.body));
  assert.equal(ergebnis.call.from, EIGENE_NUMMER);
});

test("Kriterium 3: gibt A die Nummer frei, lehnt B den naechsten Anruf mit 403 keine_tenant_nummer ab, auch wenn B sie beim Start geladen hatte", async () => {
  const db = await datenbank();
  const a = await nummerAktivierenAufA(db);
  const b = await instanz(db);
  assert.equal(nummerInKopie(b), EIGENE_NUMMER, "Ausgangslage: die Kopie von B kennt die Nummer");
  await nummerFreigebenAufA(a);

  const ergebnis = await placeCall(b);

  assert.equal(ergebnis.status, HTTP_FORBIDDEN, JSON.stringify(ergebnis.body));
  assert.equal(ergebnis.body.reason, "keine_tenant_nummer");
  assert.equal(ergebnis.anbieterAufrufe, 0);
});

test("Kriterium 3: ist die eigene Nummer nicht lesbar, antwortet B mit 503 gate_error und waehlt nicht, auch mit der Nummer in der Kopie", async () => {
  const db = await datenbank();
  await nummerAktivierenAufA(db);
  const lesen = { an: true };
  const b = await instanz(db, lesen);
  assert.equal(nummerInKopie(b), EIGENE_NUMMER, "Ausgangslage: die Kopie von B kennt die Nummer");
  lesen.an = false;

  const ergebnis = await ohneFehlerLog(() => placeCall(b));

  assert.equal(ergebnis.status, HTTP_UNAVAILABLE, JSON.stringify(ergebnis.body));
  assert.equal(ergebnis.body.reason ?? ergebnis.body.error, "gate_error");
  assert.equal(ergebnis.anbieterAufrufe, 0);
  assert.ok(ergebnis.meldungen.some((m) => m.includes("gate_error")), ergebnis.meldungen.join("\n"));
});
