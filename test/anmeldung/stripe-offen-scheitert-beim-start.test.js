import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { wireWebLogin } from "../../src/wiring/web-login.ts";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { bisDatenbankRuhig, makePgTestStore } from "../pg-helpers.js";

test("Kann ein startender Server die offenen Stripe-Kunden nicht lesen, läuft er weiter, und der Minutenlauf dafür ist geplant", { timeout: 120_000 }, async () => {
  const { store, runner, db } = await makePgTestStore();
  await db.query("ALTER TABLE stripe_kunde_abgleich RENAME TO stripe_kunde_abgleich_unlesbar");
  const geplant = [];
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app: express(),
    config: webLoginBasisKonfiguration("https://api.workos.test"),
    store,
    audit: () => {},
    provision: async () => ({}),
    zeitplan: { plane: async (name) => geplant.push(name) },
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
  });

  await zeitplaeneAnmelden();
  await bisDatenbankRuhig(runner);

  assert.ok(geplant.includes("stripe-offen"), `geplant sind: ${geplant.join(", ")}`);
});
