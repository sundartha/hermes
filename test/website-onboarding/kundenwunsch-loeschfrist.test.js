import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { makePgTestStore } from "../pg-helpers.js";

const TAG_MS = 86_400_000;

const stelleUhr = (zeitpunkt) => {
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: Date.parse(zeitpunkt) - jetztMs() });
};

test("Ein Kundenwunsch wird 12 Monate nach dem Eingang von selbst gelöscht, der Lauf dafür kommt jeden Tag", async (t) => {
  t.mock.method(console, "log", () => {});
  stelleUhr("2027-12-29T10:00:00Z");
  const { store, db, runner } = await makePgTestStore();
  const plaene = new Map();
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app: express(),
    config: webLoginBasisKonfiguration("https://api.workos.test"),
    store,
    audit: () => {},
    provision: async () => ({}),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    zeitplan: { plane: async (name, intervallMs, { lauf }) => plaene.set(name, { intervallMs, lauf }) },
  });
  await zeitplaeneAnmelden();
  for (const [wunsch, eingang] of [
    ["im Dezember geschickt", "2026-12-29T10:00:01Z"],
    ["im Januar geschickt", "2027-01-31T10:00:00Z"],
  ])
    await db.query("INSERT INTO kundenwunsch (eingegangen_at, wunsch, sprache) VALUES ($1, $2, 'de')", [eingang, wunsch]);

  const { intervallMs, lauf } = plaene.get("kundenwunsch");
  assert.equal(intervallMs, TAG_MS);
  for (const { zeitpunkt, bleiben } of [
    { zeitpunkt: "2027-12-29T10:00:01Z", bleiben: ["im Dezember geschickt", "im Januar geschickt"] },
    { zeitpunkt: "2027-12-29T10:00:02Z", bleiben: ["im Januar geschickt"] },
    { zeitpunkt: "2028-01-31T10:00:01Z", bleiben: [] },
  ]) {
    stelleUhr(zeitpunkt);
    await lauf();
    const { rows } = await db.query("SELECT wunsch FROM kundenwunsch ORDER BY eingegangen_at");
    assert.deepEqual(rows.map(({ wunsch }) => wunsch), bleiben, `gespeichert am ${zeitpunkt}`);
  }
});
