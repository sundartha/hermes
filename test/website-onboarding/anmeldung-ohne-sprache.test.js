import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { guardedBoot } from "../../src/boot-guard.ts";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { makeOnboardRoutes } from "../../src/kundenkonto/routen/api-onboard.js";
import { tenantGeoForCountry } from "../../src/kundenkonto/geo/resolve.ts";
import { tenantIdForSubject } from "../../src/begriffe/mandant.ts";
import { makePgTestStore } from "../pg-helpers.js";
import { operatorAuthPassThrough, startRouterApp } from "../operator-route-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const WEITERLEITUNG = 302;
const HTTP_OK = 200;

async function mandantenZeile(db, tenantId) {
  const { rows } = await db.query("SELECT to_jsonb(t) AS zeile FROM tenant t WHERE id = $1", [tenantId]);
  const { zeile } = rows[0];
  const sprachwerte = Object.entries(zeile)
    .filter(([spalte]) => spalte.includes("language"))
    .map(([, wert]) => wert);
  return { land: zeile.country, zeitzone: zeile.timezone, sprachwerte };
}

const ZEILE_FR_OHNE_SPRACHE = { land: "FR", zeitzone: "Europe/Paris", sprachwerte: [null] };

async function onboarden({ provisioningEnabled, tenantId }) {
  const { store, db } = await makePgTestStore();
  const app = await startRouterApp(
    makeOnboardRoutes({
      store,
      config: withConfigNamespaces({
        maxNumbers: 20,
        maxNumbersPerTenant: 5,
        provisioningEnabled,
        provisioningCountry: "DE",
        forceNumberCountry: "",
        geoEnabled: false,
        defaultTenantBudgetCents: 0,
      }),
      audit: () => {},
      provisioning: {
        queueProvisioning: async () => ({ ok: true, wert: { jobId: "job_ohne_sprache" } }),
        runProvisioningDrainExclusive: async () => {},
      },
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  try {
    const antwort = await abrufMitFrist(`${app.base}/api/onboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId, country: "FR" }),
    });
    assert.equal(antwort.status, HTTP_OK);
    const body = await antwort.json();
    await store.schreibvorgaengeAbwarten();
    return { db, body };
  } finally {
    await app.close();
  }
}

test("Web-Login legt den Mandanten mit Land und Zeitzone an und schreibt keine Sprache", async () => {
  const { store, db, runner } = await makePgTestStore();
  const basis = webLoginBasisKonfiguration("https://api.workos.test");
  const app = express();
  await guardedBoot("Web-Login/Portal", () =>
    wireWebLogin({
      sendeAlarm: () => {},
      app,
      config: {
        ...basis,
        auth: { ...basis.auth, devLoginEnabled: true },
        provisioning: { ...basis.provisioning, provisioningCountry: "FR" },
      },
      store,
      audit: () => {},
      provision: async () => ({}),
      createPortalRunner: () => runner,
      stripeWebhookPath: "/webhooks/stripe",
      appPath: "/app",
    }),
  );
  const server = await new Promise((fertig) => {
    const lauscht = app.listen(0, "127.0.0.1", () => fertig(lauscht));
  });
  try {
    const adresse = `http://127.0.0.1:${server.address().port}/auth/dev-login`;
    const antwort = await abrufMitFrist(adresse, { method: "POST", redirect: "manual" });
    assert.equal(antwort.status, WEITERLEITUNG);
  } finally {
    server.close();
  }
  assert.deepEqual(await mandantenZeile(db, tenantIdForSubject("dev-user")), ZEILE_FR_OHNE_SPRACHE);
});

test("Onboarding schreibt Land und Zeitzone, aber keine Sprache in die Mandantenzeile", async () => {
  const { db } = await onboarden({ provisioningEnabled: false, tenantId: "t_ohne_sprache" });
  assert.deepEqual(await mandantenZeile(db, "t_ohne_sprache"), ZEILE_FR_OHNE_SPRACHE);
});

test("Onboarding-Antwort ohne Nummernkauf nennt keine Sprache", async () => {
  const { body } = await onboarden({ provisioningEnabled: false, tenantId: "t_ohne_kauf" });
  assert.deepEqual(body, {
    tenantId: "t_ohne_kauf",
    numberId: body.numberId,
    status: "provisioning",
    country: "FR",
    provisioning: "disabled",
  });
});

test("Onboarding-Antwort mit eingereihtem Nummernkauf nennt keine Sprache", async () => {
  const { body } = await onboarden({ provisioningEnabled: true, tenantId: "t_mit_kauf" });
  assert.deepEqual(body, {
    tenantId: "t_mit_kauf",
    numberId: body.numberId,
    status: "provisioning",
    country: "FR",
    provisioning: "queued",
    jobId: "job_ohne_sprache",
  });
});

test("Geo-Aufloesung liefert je Land nur Land und Zeitzone", () => {
  const tabelle = [
    ["DE", { country: "DE", timezone: "Europe/Berlin" }],
    ["FR", { country: "FR", timezone: "Europe/Paris" }],
    ["US", { country: "US", timezone: "America/New_York" }],
  ];
  for (const [land, erwartet] of tabelle) assert.deepEqual(tenantGeoForCountry(land), erwartet, land);
});
