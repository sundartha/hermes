import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import express from "express";
import { makePgTestStore, warteBis } from "../pg-helpers.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";

const ZEITGRENZE_MS = 120_000;
const ZEITPLAENE = 9;

test("Zeitplan-Erster-Lauf: haengt der erste Vertragsende-Lauf, werden die weiteren Zeitplaene trotzdem angemeldet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { store, runner } = await makePgTestStore();
  let vertragsendeLaeuft = false;
  const lesen = store.plattformBindungenLesen;
  store.tenantsPendingContractEndCleanup = () => {
    vertragsendeLaeuft = true;
    return [{ id: "t_haengt" }];
  };
  store.plattformBindungenLesen = () => (vertragsendeLaeuft ? new Promise(() => {}) : lesen.call(store));
  const namen = [];
  const angemeldet = new EventEmitter();
  const stumm = [mock.method(console, "log", () => {}), mock.method(console, "error", () => {}), mock.method(console, "warn", () => {})];
  try {
    const ergebnis = await wireWebLogin({
      sendeAlarm: () => {},
      app: express(),
      config: { ...webLoginBasisKonfiguration("https://api.workos.test"), billing: { paymentEnabled: false } },
      store,
      audit: () => {},
      provision: async () => ({}),
      zeitplan: {
        plane: async (name) => {
          namen.push(name);
          angemeldet.emit("aenderung");
        },
      },
      createPortalRunner: () => runner,
      stripeWebhookPath: "/webhooks/stripe",
      appPath: "/app",
    });
    const anmelden = { fertig: false };
    const fertig = () => {
      anmelden.fertig = true;
      angemeldet.emit("aenderung");
    };
    void ergebnis.zeitplaeneAnmelden().then(fertig, fertig);
    await warteBis(t, { quellen: [angemeldet] }, () => anmelden.fertig || namen.length >= ZEITPLAENE);
    assert.deepEqual(
      namen.sort(),
      ["abgleich", "abgleich-nummern", "contract-end", "konto-loeschen", "kundenmail", "kundenwunsch", "session-aufbewahrung", "stripe-offen", "widerruf"],
      "der stuendliche Abgleich muss auch mit PAYMENT_ENABLED=false geplant sein",
    );
  } finally {
    for (const m of stumm) m.mock.restore();
  }
});
