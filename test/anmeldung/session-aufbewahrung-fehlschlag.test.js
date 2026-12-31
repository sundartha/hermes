import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { makePgTestStore } from "../pg-helpers.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";

const SECHS_STUNDEN_MS = 6 * 60 * 60 * 1000;

test("Das Aufraeumen der Sitzungen laeuft alle 6 Stunden und wirft, wenn die Datenbank das Loeschen ablehnt, damit kein Herzschlag gesetzt wird", async (t) => {
  t.mock.method(console, "error", () => {});
  const { store, runner, db } = await makePgTestStore();
  const angemeldet = new Map();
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
    zeitplan: { plane: async (name, intervallMs, lauf) => angemeldet.set(name, { intervallMs, lauf }) },
  });
  await zeitplaeneAnmelden();
  const plan = angemeldet.get("session-aufbewahrung");
  assert.equal(plan.intervallMs, SECHS_STUNDEN_MS);

  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "session", bei: "DELETE" });
  await assert.rejects(plan.lauf.lauf(), { message: stoerung.meldung });
  await stoerung.beheben();
});
