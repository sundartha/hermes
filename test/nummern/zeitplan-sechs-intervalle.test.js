import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import express from "express";
import { neueUhr, pgBossUmgebung } from "../gemeinsam/pgboss-umgebung.js";
import { makePgTestStore, warteBis } from "../pg-helpers.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { createQueue } from "../../src/nummern/eingang.ts";
import { config } from "../../src/config.ts";
import { makeConfigOverrides } from "../helpers.js";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";

const { withConfigOverrides } = makeConfigOverrides(config);

const ZEITGRENZE_MS = 120_000;
const MINUTE_MS = 60_000;
const VIERTELSTUNDE_MS = 15 * MINUTE_MS;
const STUNDE_MS = 60 * MINUTE_MS;
const SECHS_STUNDEN_MS = 6 * STUNDE_MS;
const TAG_MS = 24 * STUNDE_MS;
const TAKT_JE_ZEITPLAN = { abgleich: STUNDE_MS, "abgleich-nummern": TAG_MS, "cookie-protokoll": TAG_MS, "konto-loeschen": TAG_MS, kundenmail: MINUTE_MS, kundenwunsch: TAG_MS, "stripe-offen": MINUTE_MS, widerruf: VIERTELSTUNDE_MS };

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

test("Sechs-Intervalle-1: auch mit PAYMENT_ENABLED=false meldet das Web-Login seine Sweeps, den stuendlichen Abgleich, den Tageslauf abgleich-nummern und die Session-Aufbewahrung an, den Abgleich mit Takt 1 Stunde, den Tageslauf und das Loeschen alter Kundenwuensche und alter Cookie-Entscheidungen mit 24 Stunden, den Widerruf-Nachlauf mit 15 Minuten, den Versand der Kundenmails und das Nachholen offener Stripe-Kunden mit 1 Minute, die uebrigen mit 6 Stunden", async () => {
  const zeitplan = aufzeichnung();
  await webLogin(zeitplan, { paymentEnabled: false });
  assert.deepEqual(
    zeitplan.plaene.map((p) => p.name).sort(),
    ["abgleich", "abgleich-nummern", "contract-end", "cookie-protokoll", "konto-loeschen", "kundenmail", "kundenwunsch", "session-aufbewahrung", "stripe-offen", "widerruf"],
    "der stuendliche Abgleich und der Tageslauf abgleich-nummern muessen auch mit PAYMENT_ENABLED=false geplant sein",
  );
  for (const p of zeitplan.plaene) assert.equal(p.intervallMs, TAKT_JE_ZEITPLAN[p.name] ?? SECHS_STUNDEN_MS, p.name);
});

test("Sechs-Intervalle-2: mit aktiver Zahlung kommen der stuendliche Abgleich mit Takt 1 Stunde und der Tageslauf abgleich-nummern mit Takt 24 Stunden dazu", async () => {
  const zeitplan = aufzeichnung();
  await webLogin(zeitplan, { paymentEnabled: true });
  assert.deepEqual(zeitplan.plaene.map((p) => p.name).sort(), [
    "abgleich",
    "abgleich-nummern",
    "contract-end",
    "cookie-protokoll",
    "konto-loeschen",
    "kundenmail",
    "kundenwunsch",
    "session-aufbewahrung",
    "stripe-offen",
    "widerruf",
  ]);
  assert.equal(zeitplan.plaene.find((p) => p.name === "abgleich")?.intervallMs, STUNDE_MS, "der Abgleich laeuft jede Stunde");
  assert.equal(zeitplan.plaene.find((p) => p.name === "abgleich-nummern")?.intervallMs, TAG_MS, "der Tageslauf abgleich-nummern laeuft alle 24 Stunden");
});

test("Sechs-Intervalle-3: scheitert ein Sweep, nennt der Zeitplan ihn mit seinem Log-Kennzeichen", async () => {
  const zeitplan = aufzeichnung();
  await webLogin(zeitplan, { paymentEnabled: true });
  const fehler = mock.method(console, "error", () => {});
  try {
    for (const p of zeitplan.plaene.filter((e) => e.name !== "session-aufbewahrung")) p.lauf.beiFehler(new Error("kaputt"));
    const zeilen = fehler.mock.calls.map((a) => a.arguments.join(" "));
    assert.deepEqual(
      zeilen.sort(),
      ["[abgleich-nummern] kaputt", "[abgleich] kaputt", "[contract-end] kaputt", "[cookie-consent] kaputt", "[konto-loeschen] kaputt", "[kundenmail] kaputt", "[kundenwunsch] kaputt", "[stripe-offen] kaputt", "[widerruf] kaputt"],
    );
  } finally {
    fehler.mock.restore();
  }
});

test("Sechs-Intervalle-9: ein scheiternder memory-Lauf mit beiFehler wird gemeldet, nicht als unbehandelte Ablehnung", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const queue = withConfigOverrides({ queueBackend: "memory" }, () => createQueue());
  const gemeldet = [];
  const meldung = new EventEmitter();
  const fehler = new Error("memory-kaputt");
  const beiFehler = (f) => {
    gemeldet.push(f);
    meldung.emit("aenderung");
  };
  await queue.plane("contract-end", SECHS_STUNDEN_MS, { lauf: async () => Promise.reject(fehler), beiFehler });
  t.mock.timers.tick(SECHS_STUNDEN_MS);
  await warteBis(t, { quellen: [meldung] }, () => gemeldet.length >= 1);
  assert.deepEqual(gemeldet, [fehler]);
});

test("Sechs-Intervalle-10: ein scheiternder pg-boss-Lauf wird mit beiFehler gemeldet und im Takt nicht wiederholt", async (t) => {
  const clock = neueUhr();
  const { queue } = await pgBossUmgebung(t, { clock });
  const gemeldet = [];
  await queue.plane("contract-end", SECHS_STUNDEN_MS, {
    lauf: async () => Promise.reject(new Error("boss-kaputt")),
    beiFehler: (f) => gemeldet.push(f.message),
  });
  await clock.setTime(clock.now() + 4 * STUNDE_MS - MINUTE_MS);
  await clock.tick(2 * MINUTE_MS);
  await clock.tick(30 * MINUTE_MS);
  assert.deepEqual(gemeldet, ["boss-kaputt"]);
  assert.deepEqual(await queue.ueberfaellige(), []);
});

const HTTP_OK = 200;

test(
  "Sechs-Intervalle-11: der Boot mit pgboss legt den Zeitplan webhook-zustellung im Takt des Löschtakts an",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbankMitRolle(t);
    if (!db) return;
    const srv = await starteHermesAufEchtemPostgres(db.adresse, { QUEUE_BACKEND: "pgboss" });
    t.after(() => srv.stop());
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, HTTP_OK);
    const { rows } = await mitVerbindung(db.adresse, (verbindung) =>
      verbindung.query("SELECT name, cron FROM pgboss.schedule WHERE name LIKE '%webhook%'"),
    );
    assert.deepEqual(rows, [{ name: "zeitplan_webhook-zustellung", cron: "*/1 * * * *" }]);
  },
);
