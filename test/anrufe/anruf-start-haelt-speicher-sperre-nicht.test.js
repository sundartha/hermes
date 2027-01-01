import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";
import { schalteNebenkanaeleAb } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannDiAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";

const VON = "+491700000000";
const HTTP_OK = 200;
const HTTP_TOO_MANY = 429;
const HTTP_SERVICE_UNAVAILABLE = 503;
const STUNDE_MS = 3_600_000;
const GRENZE_HOCH = 100;
const PLAETZE_JE_KUNDE = 2;
const ziel = (nummer) => `+4917112340${String(nummer).padStart(2, "0")}`;

schalteNebenkanaeleAb();
Object.assign(process.env, {
  PRECALL_BRIEFING_ENABLED: "false",
  ASSISTANT_CONTEXT_ENABLED: "false",
  IN_CALL_CONSULT_ENABLED: "false",
  CONSULT_ENABLED: "false",
  METRICS_ENABLED: "false",
});
const { oeffneFassadeAufTestdatenbank } = await import("../pg-helpers.js");
const { speicher, db } = await oeffneFassadeAufTestdatenbank();
const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { makeLeitungsplaetze } = await import("../gemeinsam/leitungsplaetze-im-speicher.js");
const { makeCallRoutes } = await import("../../src/anrufe/routen/api-calls.ts");

const config = ({ tenant, maxCallsPerHour }) =>
  withConfigNamespaces({
    outboundFrozen: false,
    assistantContextEnabled: false,
    paymentEnabled: false,
    allowedCountryCodes: ["+49"],
    maxCallsPerHour,
    perTargetWindowMs: STUNDE_MS,
    perTargetCallCap: GRENZE_HOCH,
    multiTenant: false,
    publicUrl: "http://127.0.0.1:1",
    telnyxCallControlAppId: "cc_app_sperre",
    elevenLabsInbound: {
      scope: "allowlist",
      tenantIds: [tenant],
      sipUser: "sip-user-sperre",
      sipPassword: "p".repeat(40),
      initWebhookToken: "t".repeat(40),
    },
  });

const freieGates = (tenant) => [
  {
    name: "freie-fahrt",
    run: (ctx) => {
      Object.assign(ctx, {
        tenantId: tenant,
        fromNumber: VON,
        outboundProvider: "telnyx",
        reserveCents: 60,
        maxDur: 60,
        requestedBy: "test",
        profile: {},
      });
      return null;
    },
  },
];

const SEIT_JEHER = "1970-01-01T00:00:00.000Z";
const kontingentMit = (stundenGrenze) => async (ctx, leser) => {
  const stunde = await leser.zaehleAusgehend(SEIT_JEHER, { tenantId: ctx.tenantId });
  if (stunde >= stundenGrenze)
    return { status: 429, body: { error: "stundenlimit" }, audit: { event: "place_call_denied", grund: "stundenlimit", detail: `to=${ctx.to}` } };
  await leser.zaehleAusgehend(SEIT_JEHER, { tenantId: ctx.tenantId, to: ctx.to });
  return null;
};

async function mitRoute({ tenant, maxCallsPerHour = GRENZE_HOCH }, lauf) {
  await db.query(`INSERT INTO tenant (id, status, owner_name) VALUES ($1, 'active', $2)`, [tenant, "Jonas Beispiel"]);
  const einstellungen = config({ tenant, maxCallsPerHour });
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...vorspannDiAttrappe(),
      store: { ...speicher, numberRecordByE164: async () => ({ providerAgentPhoneNumberId: "phnum_sperre" }) },
      leitungsplaetze: makeLeitungsplaetze(),
      config: einstellungen,
      audit: () => {},
      outboundGates: freieGates(tenant),
      callQuotaDenial: kontingentMit(maxCallsPerHour),
      voiceControl: () => ({}),
      terminateAndBillCall: async () => {},
      hangUpAction: () => null,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      tenant: { requestTenant: () => tenant, requireTenant: () => tenant, tenantOwnsCall: () => true },
      consultDelivery: { waitForEvent: async () => ({}) },
      internalIdentity: () => null,
      OWNER_ID: "owner",
    }),
  );
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  const rufeAn = async (nummer) => {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: ziel(nummer), objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
    });
    return { status: antwort.status, body: await antwort.json() };
  };
  try {
    return await lauf(rufeAn);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await db.query(`DELETE FROM leitungsplatz`);
  }
}

const anrufZeilen = async (tenant) =>
  (await db.query(`SELECT id, to_e164 AS "to" FROM call WHERE tenant_id = $1 ORDER BY seq`, [tenant])).rows;

const ausgehendePlaetze = async (tenant) =>
  (
    await db.query(
      `SELECT DISTINCT call_id AS "callId" FROM leitungsplatz WHERE tenant_id = $1 AND richtung = 'ausgehend' ORDER BY call_id`,
      [tenant],
    )
  ).rows.map((zeile) => zeile.callId);

async function belegeFremdePlaetze(tenant) {
  const fremde = Array.from({ length: PLAETZE_JE_KUNDE }, (_, nummer) => `fremd_${tenant}_${nummer}`);
  for (const callId of fremde)
    await db.query(
      `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um, richtung)
       VALUES ($1, 'elevenlabs', $2, now() + interval '10 minutes', 'ausgehend')`,
      [callId, tenant],
    );
  return fremde;
}

async function mitScheiterndemAnlegen(nummer, lauf) {
  await db.exec(`
    CREATE FUNCTION anruf_nicht_anlegbar() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.to_e164 = '${ziel(nummer)}' THEN RAISE EXCEPTION 'Anruf nicht anlegbar'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER anruf_nicht_anlegbar BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION anruf_nicht_anlegbar();`);
  try {
    return await lauf();
  } finally {
    await db.exec(`DROP TRIGGER anruf_nicht_anlegbar ON call; DROP FUNCTION anruf_nicht_anlegbar();`);
  }
}

test("Bei bereits laufendem Anruf an dieselbe Nummer gilt die Dedup-Antwort vor Stundenlimit und Leitungsplatz", async () => {
  const tenant = "T-dedup";
  await mitRoute({ tenant, maxCallsPerHour: 1 }, async (rufeAn) => {
    const erst = await rufeAn(1);
    assert.equal(erst.status, HTTP_OK, JSON.stringify(erst.body));
    await belegeFremdePlaetze(tenant);
    const zweit = await rufeAn(1);
    assert.equal(zweit.status, HTTP_OK, JSON.stringify(zweit.body));
    assert.equal(zweit.body.deduplicated, true);
    assert.equal(zweit.body.callId, erst.body.callId);
    assert.deepEqual(await anrufZeilen(tenant), [{ id: erst.body.callId, to: ziel(1) }]);
  });
});

test("Ist das Stundenlimit erreicht, lautet die Ablehnung stundenlimit, auch wenn die Plaetze des Kunden voll sind, und es entsteht weder Anruf noch Platz", async () => {
  const tenant = "T-stunde";
  await mitRoute({ tenant, maxCallsPerHour: 1 }, async (rufeAn) => {
    const erst = await rufeAn(2);
    assert.equal(erst.status, HTTP_OK, JSON.stringify(erst.body));
    await belegeFremdePlaetze(tenant);
    const vorher = await ausgehendePlaetze(tenant);
    const res = await rufeAn(3);
    assert.equal(res.status, HTTP_TOO_MANY);
    assert.deepEqual(res.body, { error: "stundenlimit", reason: "stundenlimit" });
    assert.deepEqual(await anrufZeilen(tenant), [{ id: erst.body.callId, to: ziel(2) }]);
    assert.deepEqual(await ausgehendePlaetze(tenant), vorher);
  });
});

test("Sind die Plaetze des Kunden in der Datenbank belegt, antwortet die Route gleichzeitig_limit und legt keinen Anruf an", async () => {
  const tenant = "T-voll";
  await mitRoute({ tenant }, async (rufeAn) => {
    const fremde = await belegeFremdePlaetze(tenant);
    const res = await rufeAn(4);
    assert.equal(res.status, HTTP_TOO_MANY, JSON.stringify(res.body));
    assert.deepEqual(res.body, { error: "gleichzeitig_limit", reason: "gleichzeitig_limit" });
    assert.deepEqual(await anrufZeilen(tenant), []);
    assert.deepEqual(await ausgehendePlaetze(tenant), [...fremde].sort());
  });
});

test("Scheitert das Schreiben des Anrufs, antwortet die Route 503 ohne Anruf und ohne Leitungsplatz, und der naechste Anruf laeuft durch", async () => {
  const tenant = "T-fehler";
  await mitRoute({ tenant }, async (rufeAn) => {
    const res = await mitScheiterndemAnlegen(5, () => rufeAn(5));
    assert.equal(res.status, HTTP_SERVICE_UNAVAILABLE);
    assert.deepEqual(res.body, { error: "call_not_created" });
    assert.deepEqual(await anrufZeilen(tenant), []);
    assert.deepEqual(await ausgehendePlaetze(tenant), []);
    const naechster = await rufeAn(6);
    assert.equal(naechster.status, HTTP_OK, JSON.stringify(naechster.body));
    assert.deepEqual(await anrufZeilen(tenant), [{ id: naechster.body.callId, to: ziel(6) }]);
    assert.deepEqual(await ausgehendePlaetze(tenant), [naechster.body.callId]);
  });
});

test("Zwei gleichzeitige Anrufe desselben Mandanten an dieselbe Nummer legen einen Anruf mit einem Leitungsplatz an, der zweite ist dedupliziert", async () => {
  const tenant = "T-gleich";
  await mitRoute({ tenant }, async (rufeAn) => {
    const antworten = await Promise.all([rufeAn(7), rufeAn(7)]);
    assert.deepEqual(antworten.map((antwort) => antwort.status), [HTTP_OK, HTTP_OK], JSON.stringify(antworten));
    assert.deepEqual(antworten.map((antwort) => antwort.body.deduplicated).sort(), [false, true]);
    const [callId] = new Set(antworten.map((antwort) => antwort.body.callId));
    assert.equal(antworten[0].body.callId, antworten[1].body.callId);
    assert.deepEqual(await anrufZeilen(tenant), [{ id: callId, to: ziel(7) }]);
    assert.deepEqual(await ausgehendePlaetze(tenant), [callId]);
  });
});
