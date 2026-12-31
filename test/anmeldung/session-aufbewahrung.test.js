import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { starteGeplantenLauf } from "../../src/utils/eingang.ts";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { makeAccounts } from "../../src/kundenkonto/web-auth.js";
import { makePgTestStore } from "../pg-helpers.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";

const KUNDE_SUB = "sub-aufbewahrung";
const LAUF = "session-aufbewahrung";

const SITZUNGEN = [
  { id: "s-abgelaufen-31", ablauf: `now() - interval '31 days'`, ungueltig: "NULL" },
  { id: "s-abgelaufen-29", ablauf: `now() - interval '29 days'`, ungueltig: "NULL" },
  { id: "s-aktiv", ablauf: `now() + interval '1 hour'`, ungueltig: "NULL" },
  { id: "s-ungueltig-31", ablauf: `now() + interval '1 hour'`, ungueltig: `now() - interval '31 days'` },
  { id: "s-ungueltig-29", ablauf: `now() - interval '40 days'`, ungueltig: `now() - interval '29 days'` },
];

test("Der Aufräumlauf löscht Sitzungen, die seit mehr als 30 Tagen abgelaufen oder ungültig sind, die übrigen bleiben", async (t) => {
  t.mock.method(console, "log", () => {});
  const { store, runner, db } = await makePgTestStore();
  const konto = await makeAccounts(runner).upsertOnFirstLogin({ sub: KUNDE_SUB, email: "aufbewahrung@x.test" });
  for (const { id, ablauf, ungueltig } of SITZUNGEN)
    await db.query(
      `INSERT INTO session (id, sub, tenant_id, expires_at, invalidated_at) VALUES ($1, $2, $3, ${ablauf}, ${ungueltig})`,
      [id, KUNDE_SUB, konto.tenantId],
    );
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app: express(),
    config: webLoginBasisKonfiguration("https://api.workos.test"),
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "dry_run" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
  });
  await zeitplaeneAnmelden();

  await starteGeplantenLauf(LAUF);

  const { rows } = await db.query("SELECT id FROM session ORDER BY id");
  assert.deepEqual(rows.map(({ id }) => id), ["s-abgelaufen-29", "s-aktiv", "s-ungueltig-29"]);
});
