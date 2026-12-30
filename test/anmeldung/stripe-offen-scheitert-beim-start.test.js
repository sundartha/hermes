import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";

import { wireWebLogin } from "../../src/wiring/web-login.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { bisDatenbankRuhig, makePgTestStore } from "../pg-helpers.js";

test("Kann ein startender Server die offenen Stripe-Kunden nicht lesen, steht das einmal mit [stripe-offen] im Protokoll, und der Minutenlauf ist trotzdem geplant", { timeout: 120_000 }, async (t) => {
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
  const fehler = mock.method(console, "error", () => {});
  t.after(() => fehler.mock.restore());

  await zeitplaeneAnmelden();
  await bisDatenbankRuhig(runner);

  const zeilen = fehler.mock.calls.map(({ arguments: teile }) => teile.join(" "));
  assert.deepEqual(zeilen.filter((zeile) => zeile.startsWith("[stripe-offen]")), ['[stripe-offen] relation "stripe_kunde_abgleich" does not exist']);
  assert.ok(geplant.includes("stripe-offen"), `geplant sind: ${geplant.join(", ")}`);
});
