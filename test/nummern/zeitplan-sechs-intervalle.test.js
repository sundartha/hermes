import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import express from "express";
import { neueUhr, pgBossUmgebung } from "../gemeinsam/pgboss-umgebung.js";
import { makePgTestStore, warteBis } from "../pg-helpers.js";
import { wireWebLogin } from "../../src/wiring/web-login.ts";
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

test("Auch ohne Zahlungen (PAYMENT_ENABLED=false) meldet das Web-Login jeden Zeitplan mit seinem Takt an", async () => {
  const zeitplan = aufzeichnung();
  await webLogin(zeitplan, { paymentEnabled: false });
  assert.deepEqual(Object.fromEntries(zeitplan.plaene.map(({ name, intervallMs }) => [name, intervallMs])), {
    kundenmail: MINUTE_MS,
    "stripe-offen": MINUTE_MS,
    widerruf: VIERTELSTUNDE_MS,
    abgleich: STUNDE_MS,
    "contract-end": SECHS_STUNDEN_MS,
    "session-aufbewahrung": SECHS_STUNDEN_MS,
    "abgleich-nummern": TAG_MS,
    "cookie-protokoll": TAG_MS,
    "konto-loeschen": TAG_MS,
    kundenwunsch: TAG_MS,
  });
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
