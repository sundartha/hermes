import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { makeLeitungsplaetze } from "../../src/store.js";
import { makeCallRoutes } from "../../src/routes/api-calls.ts";
import { makeOutboundGates } from "../../src/telephony/outbound-gates.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { EL_OUTBOUND_CONFIG } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { vorspannDiAttrappe, vorspannKonfig, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { KONTINGENT_JE_TARIF, aboMitFreienMinuten, nutzungsereignisseNachgeladen } from "../helpers/freie-minuten.js";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVICE_UNAVAILABLE = 503;
const TENANT = "T";
const INHABER = "Alice Beispiel";
const ABSENDER_DE = "+491700000000";
const ABSENDER_US = "+12025550100";
const NUMMER_ALT = "+4915100000001";
const NUMMER_NEU = "+4915100000002";
const US_ZIEL_OHNE_VORWAHL = "2025550123";
const US_ZIEL = "+12025550123";
const AUFTRAG = "Tisch fuer zwei reservieren";
const AUFBEWAHRUNG_TAGE = 30;
const LESEFRIST_MS = 200;
const KUNDE_LESEN = /FROM tenant t\s/;
const GATE_ERROR = /^place_call_denied to=\S+ grund=gate_error/;

const routenKonfig = ({ erlaubteMandanten, laender = ["+49"], zielGrenze = 100 }) =>
  withConfigNamespaces({
    outboundFrozen: false,
    assistantContextEnabled: false,
    paymentEnabled: false,
    platformSpendCapCents: 800,
    allowedCountryCodes: laender,
    maxCallsPerHour: 100,
    perTargetWindowMs: 3600000,
    perTargetCallCap: zielGrenze,
    multiTenant: false,
    diagnosticRetentionDays: AUFBEWAHRUNG_TAGE,
    ownerSelfCallEnabled: true,
    ownerSelfCallTenantIds: erlaubteMandanten,
    minutenJeTarif: KONTINGENT_JE_TARIF,
    ...vorspannKonfig([TENANT], EL_OUTBOUND_CONFIG),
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

function kundeLesenSchalter() {
  let freigeben = () => {};
  return {
    an: true,
    haengt: null,
    haengen() {
      this.haengt = new Promise((weiter) => {
        freigeben = weiter;
      });
    },
    freigeben: () => freigeben(),
  };
}

async function instanz(db, lesen = kundeLesenSchalter()) {
  const runner = {
    withClient: (fn) =>
      fn({
        query: async (text, params) => {
          if (KUNDE_LESEN.test(text) && !lesen.an) throw new Error("kunde nicht lesbar");
          if (KUNDE_LESEN.test(text) && lesen.haengt) await lesen.haengt;
          return db.query(text, params);
        },
        exec: (sql) => db.exec(sql),
      }),
  };
  const store = makePgStoreMitSperre(runner, { einstellungenFristMs: LESEFRIST_MS });
  const { zustandsFunktionen } = await import("../../src/store.js");
  Object.assign(store, zustandsFunktionen(store));
  await store.init();
  return store;
}

async function zweiInstanzen({ vorhandeneNummer = null, land = "DE" } = {}) {
  Object.assign(process.env, BUDGET_ALT);
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanz(db);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [TENANT]);
  await db.query(`INSERT INTO tenant (id, status, owner_name, first_name, country) VALUES ($1, 'active', $2, 'Alice', $3)`, [
    TENANT,
    INHABER,
    land,
  ]);
  const lesen = kundeLesenSchalter();
  const a = await instanz(db);
  await a.setProfile(TENANT, { maxCallsPerHour: 50 });
  if (vorhandeneNummer) await nummerSpeichern(a, vorhandeneNummer);
  const b = await instanz(db, lesen);
  return { db, a, b, lesen };
}

function torSpeicher(store, { absender, zaehle }) {
  const nummer = vorspannSeedNummer({ tenantId: TENANT, nummer: absender, registrierung: "phnum_vp" });
  return mitSperreGelesen({
    ...store,
    kycReached: () => true,
    tenantInactive: () => false,
    tenantActiveSubscriber: () => true,
    tenantSubscription: () => aboMitFreienMinuten(),
    nutzungsereignisseNachladen: nutzungsereignisseNachgeladen,
    countOutboundCallsSince: zaehle,
    aktiveNummerVon: async (tenantId) => (tenantId === TENANT ? nummer : null),
    numberRecordByE164: async (e164) => ({ e164, tenantId: TENANT, providerAgentPhoneNumberId: "phnum_vp" }),
    load: () => ({ ...store.load(), numbers: [nummer] }),
  });
}

function routeAuf(store, { erlaubt = [TENANT], absender = ABSENDER_DE, laender, zielGrenze, zaehle = async () => 0, audit, vorspann }) {
  const speicher = torSpeicher(store, { absender, zaehle });
  const config = routenKonfig({ erlaubteMandanten: erlaubt, laender, zielGrenze });
  const { gates, callQuotaDenial } = makeOutboundGates({
    store: speicher,
    config,
    requestTenant: () => TENANT,
    internalIdentity: () => null,
    OWNER_ID: "owner",
    TENANT_REJECT: "reject",
  });
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...vorspann,
      store: speicher,
      leitungsplaetze: makeLeitungsplaetze(),
      config,
      audit,
      outboundGates: gates,
      callQuotaDenial,
      voiceControl: () => ({ originateCall: async () => ({ sid: "sid_nummer" }), endCall: async () => {} }),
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

async function rufeAn(store, ziel, optionen = {}) {
  const meldungen = [];
  const vorspann = vorspannDiAttrappe();
  const app = routeAuf(store, { ...optionen, vorspann, audit: (aktion, _req, detail) => meldungen.push(`${aktion} ${detail}`) });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: ziel, objective: AUFTRAG, opening_sentence: `Es geht um Folgendes: ${AUFTRAG}.`, diagnostic: true }),
    });
    const body = await antwort.json();
    const call = body.callId ? await store.leseCall(body.callId) : null;
    return { status: antwort.status, body, call, meldungen, gewaehlt: vorspann.gewaehlt };
  } finally {
    server.closeAllConnections();
    await new Promise((fertig) => server.close(fertig));
  }
}

async function nummerSpeichern(store, nummer) {
  await store.setPrivateNumber(TENANT, nummer);
  await store.drainFlushes();
}

async function anrufeImSpeicher(db) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [TENANT]);
  const { rows } = await db.query(`SELECT count(*)::int AS anzahl FROM call WHERE tenant_id = $1`, [TENANT]);
  return rows[0].anzahl;
}

async function beendeAnruf(db, callId) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [TENANT]);
  await db.query(`UPDATE call SET status = 'completed' WHERE id = $1`, [callId]);
}

test("eine Nummer, die A speichert, erkennt B als eigene, ohne die Kopie nachzuladen", async () => {
  const { a, b } = await zweiInstanzen();
  await nummerSpeichern(a, NUMMER_ALT);

  const ergebnis = await rufeAn(b, NUMMER_ALT);

  assert.equal(ergebnis.status, HTTP_OK);
  assert.equal(ergebnis.call.calleeIsOwner, true);
  assert.equal(ergebnis.call.diagnostic, true);
});

test("aendert A die eigene Nummer, beginnt ein Anruf auf B an die alte Nummer mit dem vollen Offenlegungssatz, an die neue als Eigenanruf", async () => {
  const { a, b } = await zweiInstanzen({ vorhandeneNummer: NUMMER_ALT });
  assert.equal(b.tenantPrivateNumber(TENANT), NUMMER_ALT, "Ausgangslage: die Kopie von B kennt die alte Nummer");
  await nummerSpeichern(a, NUMMER_NEU);

  const alt = await rufeAn(b, NUMMER_ALT);
  const neu = await rufeAn(b, NUMMER_NEU);

  assert.equal(alt.status, HTTP_OK);
  assert.equal(alt.call.calleeIsOwner, false, "an die alte Nummer gilt der volle Offenlegungssatz");
  assert.equal(alt.call.diagnostic, false);
  assert.equal(neu.status, HTTP_OK);
  assert.equal(neu.call.calleeIsOwner, true, "an die neue Nummer spricht der Agent den Kunden direkt an");
});

test("loescht A die eigene Nummer, ist die alte Nummer auf B kein Eigentuemer mehr", async () => {
  const { a, b } = await zweiInstanzen({ vorhandeneNummer: NUMMER_ALT });
  assert.equal(b.tenantPrivateNumber(TENANT), NUMMER_ALT, "Ausgangslage: die Kopie von B kennt die Nummer");
  await nummerSpeichern(a, null);

  const ergebnis = await rufeAn(b, NUMMER_ALT);

  assert.equal(ergebnis.call.calleeIsOwner, false);
});

test("aendert A die eigene Nummer, gilt auf B die Ziel-Grenze wieder fuer die alte Nummer", async () => {
  const { a, b } = await zweiInstanzen({ vorhandeneNummer: NUMMER_ALT });
  await nummerSpeichern(a, NUMMER_NEU);
  const zaehle = async (_seit, filter) => (filter?.to === NUMMER_ALT ? 1 : 0);

  const alt = await rufeAn(b, NUMMER_ALT, { zielGrenze: 1, zaehle });
  const neu = await rufeAn(b, NUMMER_NEU, { zielGrenze: 0, zaehle });

  assert.equal(alt.status, HTTP_TOO_MANY_REQUESTS, `erhalten ${alt.status} ${JSON.stringify(alt.body)}`);
  assert.equal(alt.body.error, "ziel_limit");
  assert.deepEqual(alt.gewaehlt, [], "beim Anbieter startet kein Anruf");
  assert.equal(neu.status, HTTP_OK, "die neue eigene Nummer ist von der Ziel-Grenze ausgenommen");
});

test("aendert A die eigene Nummer, gilt auf B die Ziel-Grenze fuer die alte Nummer auch bei der zweiten Pruefung im Claim-Lock", async () => {
  const { db, a, b } = await zweiInstanzen({ vorhandeneNummer: NUMMER_ALT });
  const frueher = await rufeAn(a, NUMMER_ALT);
  assert.equal(frueher.status, HTTP_OK, "Ausgangslage: ein frueherer Eigenanruf an die alte Nummer");
  await beendeAnruf(db, frueher.call.id);
  await nummerSpeichern(a, NUMMER_NEU);

  const alt = await rufeAn(b, NUMMER_ALT, { zielGrenze: 1 });

  assert.equal(alt.status, HTTP_TOO_MANY_REQUESTS, `erhalten ${alt.status} ${JSON.stringify(alt.body)}`);
  assert.equal(alt.body.error, "ziel_limit");
  assert.deepEqual(alt.gewaehlt, [], "beim Anbieter startet kein Anruf");
  assert.equal(await anrufeImSpeicher(db), 1, "es entsteht kein zweiter Anruf-Datensatz");
});

test("aendert A das Land, ergaenzen A und B eine Nummer ohne Laendervorwahl zum selben Wahlziel", async () => {
  const { db, a, b } = await zweiInstanzen({ land: "DE" });
  assert.equal(b.tenantGeo(TENANT).country, "DE", "Ausgangslage: die Kopie von B kennt das alte Land");
  await a.setTenantGeo(TENANT, { country: "US", timezone: "America/New_York" });
  const optionen = { absender: ABSENDER_US, laender: ["+1", "+49"] };

  const aufA = await rufeAn(a, US_ZIEL_OHNE_VORWAHL, optionen);
  if (aufA.call) await beendeAnruf(db, aufA.call.id);
  const aufB = await rufeAn(b, US_ZIEL_OHNE_VORWAHL, optionen);

  for (const [name, ergebnis] of [["A", aufA], ["B", aufB]]) {
    assert.equal(ergebnis.status, HTTP_OK, `${name}: erhalten ${ergebnis.status} ${JSON.stringify(ergebnis.body)}`);
    assert.equal(ergebnis.call.to, US_ZIEL, `${name} waehlt ${US_ZIEL}`);
    assert.equal(ergebnis.gewaehlt.length, 1, `${name}: beim Anbieter startet genau ein Anruf`);
    assert.equal(ergebnis.meldungen.filter((meldung) => meldung.startsWith(`place_call to=${US_ZIEL} `)).length, 1, name);
  }
});

test("ist die Kundenzeile auf B nicht lesbar, wird nicht gewaehlt: 503 gate_error mit Audit", async () => {
  const { db, a, b, lesen } = await zweiInstanzen();
  await nummerSpeichern(a, NUMMER_ALT);
  lesen.an = false;

  const ergebnis = await rufeAn(b, NUMMER_ALT);

  assert.equal(ergebnis.status, HTTP_SERVICE_UNAVAILABLE, `erhalten ${ergebnis.status} ${JSON.stringify(ergebnis.body)}`);
  assert.equal(ergebnis.body.error, "gate_error");
  assert.deepEqual(ergebnis.gewaehlt, [], "beim Anbieter startet kein Anruf");
  assert.equal(ergebnis.meldungen.filter((meldung) => GATE_ERROR.test(meldung)).length, 1, ergebnis.meldungen.join("\n"));
  assert.equal(await anrufeImSpeicher(db), 0, "es entsteht kein Anruf-Datensatz");
});

test("antwortet die Kundenzeile auf B nicht innerhalb der Frist, wird nicht gewaehlt: 503 gate_error mit Audit", async () => {
  const { db, a, b, lesen } = await zweiInstanzen();
  await nummerSpeichern(a, NUMMER_ALT);
  lesen.haengen();

  let ergebnis;
  try {
    ergebnis = await rufeAn(b, NUMMER_ALT);
  } finally {
    lesen.freigeben();
  }

  assert.equal(ergebnis.status, HTTP_SERVICE_UNAVAILABLE, `erhalten ${ergebnis.status} ${JSON.stringify(ergebnis.body)}`);
  assert.equal(ergebnis.body.error, "gate_error");
  assert.deepEqual(ergebnis.gewaehlt, [], "beim Anbieter startet kein Anruf");
  assert.equal(ergebnis.meldungen.filter((meldung) => GATE_ERROR.test(meldung)).length, 1, ergebnis.meldungen.join("\n"));
  assert.equal(await anrufeImSpeicher(db), 0, "es entsteht kein Anruf-Datensatz");
});

test("ein Mandant ausserhalb der Allowlist bleibt kein Eigentuemer, auch mit gleicher Nummer", async () => {
  const { a, b } = await zweiInstanzen();
  await nummerSpeichern(a, NUMMER_ALT);

  const ergebnis = await rufeAn(b, NUMMER_ALT, { erlaubt: ["t_anderer"] });

  assert.equal(ergebnis.call.calleeIsOwner, false);
});

test("A liest die eigene Nummer sofort nach dem bestaetigten Speichern, ohne auf die Schreibreihe zu warten", async () => {
  const { a } = await zweiInstanzen();

  await a.setPrivateNumber(TENANT, NUMMER_ALT);

  assert.equal((await a.kunde(TENANT)).privateNumber, NUMMER_ALT);
});

test("ein Mandant ohne Nummer liefert null", async () => {
  const { b } = await zweiInstanzen();

  assert.equal((await b.kunde(TENANT)).privateNumber, null);
});
