import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { startInboundHarness } from "../helpers/inbound-router-harness.js";
import { localeFor } from "../../src/i18n/locales.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { voiceAttrs } from "../../src/telephony/adapters/telnyx/render.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannDiAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";

test("GAP-24 (Mechanismus, gruen) - der Inbound-Gather traegt den Sprach-Hint des Calls", async () => {
  for (const lang of ["fr", "en"]) {
    const { url, stop } = await startInboundHarness({
      seed: {
        numbers: [
          {
            id: "num_gap24",
            e164: "+4930000000",
            tenantId: BOOTSTRAP_TENANT_ID,
            provider: "telnyx",
            status: "active",
            language: lang,
          },
        ],
      },
    });
    try {
      const res = await abrufMitFrist(`${url}/voice/incoming`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ From: "+491700000000", To: "+4930000000", CallSid: "CAgap24" }),
      });
      const xml = await res.text();
      const expected = voiceAttrs(localeFor(lang).voiceProfile).language;
      assert.match(xml, new RegExp(`<Gather\\b[^>]*\\blanguage="${expected}"`), `Sprache ${lang} -> ${expected}`);
    } finally {
      await stop();
    }
  }
});

test("OUT-27 (Mechanismus, gruen) - der TeXML-Originationspfad reicht das gegatete 'to' unveraendert durch", async () => {
  process.env.PRECALL_BRIEFING_ENABLED = "false";
  process.env.ASSISTANT_CONTEXT_ENABLED = "false";
  process.env.IN_CALL_CONSULT_ENABLED = "false";
  process.env.CONSULT_ENABLED = "false";
  process.env.METRICS_ENABLED = "false";
  const { speicher, db } = await oeffneFassadeAufPglite();
  const { makeCallRoutes } = await import("../../src/anrufe/routen/api-calls.ts");

  for (const [index, to] of ["+12025550123", "+491713920012", "01713920012", "011441234567", "2125550123"].entries()) {
    const mandant = `t_out27_${String(index)}`;
    await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [mandant]);
    const originateCalls = [];
    const voiceControl = () => ({
      originateCall: async (params) => {
        originateCalls.push(params);
        return { sid: "sid_out27" };
      },
    });
    const outboundGates = [
      {
        name: "stub-fill-ctx",
        run: (ctx) => {
          Object.assign(ctx, {
            to,
            tenantId: mandant,
            fromNumber: "+491700000000",
            outboundProvider: "telnyx",
            maxDur: 600,
            reserveCents: 0,
            requestedBy: "test",
            objective: "Test",
            numberRecord: { tenantId: mandant },
          });
          return null;
        },
      },
    ];
    const config = {
      voice: { elevenLabsOutbound: { enabled: false } },
      tenancy: { assistantContextEnabled: false, multiTenant: false },
      server: { publicUrl: "https://agent.test" },
      privacy: { diagnosticRetentionDays: 0 },
    };
    const store = {
      ...speicher,
      tenantPrivateNumber: () => null,
      resolveProfile: () => ({ allowConsult: false }),
      releaseOutboundReserveCents: () => true,
    };
    const app = express();
    app.use(express.json());
    app.use(
      makeCallRoutes({
        ...vorspannDiAttrappe(),
        store,
        leitungsplaetze: speicher.leitungsplaetze,
        config,
        audit: () => {},
        outboundGates,
        callQuotaDenial: () => null,
        voiceControl,
        terminateAndBillCall: async () => {},
        hangUpAction: () => null,
        billThunk: () => () => {},
        finishCall: () => {},
        arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
        tenant: {
          requestTenant: () => mandant,
          requireTenant: () => mandant,
          tenantOwnsCall: () => true,
        },
        consultDelivery: { waitForEvent: async () => ({}) },
        internalIdentity: () => null,
        OWNER_ID: "owner",
      }),
    );
    const server = await new Promise((resolve) => {
      const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
    });
    try {
      await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ to, objective: "Test", opening_sentence: "Es geht um Folgendes: Test." }),
      });
      assert.equal(originateCalls.length, 1, `${to}: genau ein Wahlversuch`);
      assert.equal(originateCalls[0].to, to, `${to} muss unveraendert an den Provider gehen`);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
});
