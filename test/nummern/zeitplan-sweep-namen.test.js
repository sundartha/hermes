import { test, mock } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { makePgTestStore } from "../pg-helpers.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";

const MINUTE_MS = 60_000;
const VIERTELSTUNDE_MS = 15 * MINUTE_MS;
const STUNDE_MS = 60 * 60_000;
const SECHS_STUNDEN_MS = 6 * STUNDE_MS;
const TAG_MS = 24 * STUNDE_MS;
const TAKT_JE_ZEITPLAN = { abgleich: STUNDE_MS, "abgleich-nummern": TAG_MS, "konto-loeschen": TAG_MS, kundenmail: MINUTE_MS, widerruf: VIERTELSTUNDE_MS };

function aufzeichnung() {
  const plaene = [];
  return {
    plaene,
    plane: async (name, intervallMs, lauf) => {
      plaene.push({ name, intervallMs, lauf });
    },
  };
}

async function webLogin(zeitplan, billing) {
  const { store, runner } = await makePgTestStore();
  const konfiguration = webLoginBasisKonfiguration("https://api.workos.test");
  const stumm = [mock.method(console, "log", () => {}), mock.method(console, "error", () => {})];
  try {
    const { zeitplaeneAnmelden } = await wireWebLogin({
      sendeAlarm: () => {},
      app: express(),
      config: { ...konfiguration, billing },
      store,
      audit: () => {},
      provision: async () => ({}),
      zeitplan,
      createPortalRunner: () => runner,
      stripeWebhookPath: "/webhooks/stripe",
      appPath: "/app",
    });
    await zeitplaeneAnmelden();
  } finally {
    for (const m of stumm) m.mock.restore();
  }
}

test("Sweep-Namen-1: auch mit PAYMENT_ENABLED=false meldet das Web-Login seine Sweeps, den stuendlichen Abgleich, den Tageslauf abgleich-nummern und die Session-Aufbewahrung an, den Abgleich mit Takt 1 Stunde, den Tageslauf mit 24 Stunden, den Widerruf-Nachlauf mit 15 Minuten, den Versand der Kundenmails mit 1 Minute, die uebrigen mit 6 Stunden", async () => {
  const zeitplan = aufzeichnung();
  await webLogin(zeitplan, { paymentEnabled: false });
  assert.deepEqual(
    zeitplan.plaene.map((p) => p.name).sort(),
    ["abgleich", "abgleich-nummern", "cancellation-mail", "contract-end", "konto-loeschen", "kundenmail", "session-aufbewahrung", "widerruf"],
    "der stuendliche Abgleich und der Tageslauf abgleich-nummern muessen auch mit PAYMENT_ENABLED=false geplant sein",
  );
  for (const p of zeitplan.plaene) assert.equal(p.intervallMs, TAKT_JE_ZEITPLAN[p.name] ?? SECHS_STUNDEN_MS, p.name);
});

test("Sweep-Namen-2: mit aktiver Zahlung kommen der stuendliche Abgleich mit Takt 1 Stunde und der Tageslauf abgleich-nummern mit Takt 24 Stunden dazu", async () => {
  const zeitplan = aufzeichnung();
  await webLogin(zeitplan, { paymentEnabled: true });
  assert.deepEqual(zeitplan.plaene.map((p) => p.name).sort(), [
    "abgleich",
    "abgleich-nummern",
    "cancellation-mail",
    "contract-end",
    "konto-loeschen",
    "kundenmail",
    "session-aufbewahrung",
    "widerruf",
  ]);
  assert.equal(zeitplan.plaene.find((p) => p.name === "abgleich")?.intervallMs, STUNDE_MS, "der Abgleich laeuft jede Stunde");
  assert.equal(zeitplan.plaene.find((p) => p.name === "abgleich-nummern")?.intervallMs, TAG_MS, "der Tageslauf abgleich-nummern laeuft alle 24 Stunden");
});

test("Sweep-Namen-3: scheitert ein Sweep, nennt der Zeitplan ihn mit seinem Log-Kennzeichen", async () => {
  const zeitplan = aufzeichnung();
  await webLogin(zeitplan, { paymentEnabled: true });
  const fehler = mock.method(console, "error", () => {});
  try {
    for (const p of zeitplan.plaene.filter((e) => e.name !== "session-aufbewahrung")) p.lauf.beiFehler(new Error("kaputt"));
    const zeilen = fehler.mock.calls.map((a) => a.arguments.join(" "));
    assert.deepEqual(
      zeilen.sort(),
      ["[abgleich-nummern] kaputt", "[abgleich] kaputt", "[cancellation-mail] kaputt", "[contract-end] kaputt", "[konto-loeschen] kaputt", "[kundenmail] kaputt", "[widerruf] kaputt"],
    );
  } finally {
    fehler.mock.restore();
  }
});

