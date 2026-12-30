import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";

import { makeGracefulShutdown, zaehleAbschluesse } from "../../src/abschalten.js";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { uhrAnhalten } from "../helpers/test-uhr.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { starteBetterStackAttrappe } from "./better-stack-attrappe.mjs";
import { warteAuf } from "./instanz-ausgabe.js";
import { echteDatenbank } from "./postgres-datenbank.js";
import { datenbankAntwortetWeiter } from "./speicher-mit-haltestellen.js";

const CONFIG = { server: { shutdownDrainTimeoutMs: 10000 } };
const TEILFRIST_MS = 8000;
const GESAMTFRIST_MS = 10000;

function aufbau() {
  const abschluesse = zaehleAbschluesse();
  const ereignisse = [];
  const logs = [];
  const stoppen = makeGracefulShutdown({
    httpServer: { close: () => {}, closeIdleConnections() {} },
    store: {
      schreibvorgaengeAbwarten: async (bis) => {
        await bis;
        ereignisse.push("geschrieben");
      },
    },
    config: CONFIG,
    abschluesse,
    exit: (code) => ereignisse.push(`exit${code}`),
    log: (zeile) => logs.push(zeile),
    logError: () => {},
  });
  return { abschluesse, ereignisse, logs, stoppen };
}

function offenerAbschluss(ereignisse) {
  let fertigstellen;
  const summary = new Promise((resolve) => (fertigstellen = resolve));
  const finishCall = async () => {
    await summary;
    ereignisse.push("benachrichtigung", "sms", "mail");
  };
  return { finishCall, fertigstellen };
}

async function einTakt() {
  await new Promise((resolve) => setImmediate(resolve));
}

test("exit(0) erst nach Benachrichtigung, SMS und Mail des laufenden Abschlusses", async () => {
  const { abschluesse, ereignisse, stoppen } = aufbau();
  const { finishCall, fertigstellen } = offenerAbschluss(ereignisse);
  const laufend = abschluesse.umhuelle(finishCall)({ id: "c1" });
  const fertig = stoppen("SIGTERM");
  await einTakt();
  assert.deepEqual(ereignisse, [], "Abschluss offen: noch nicht fertig geschrieben, kein Exit");
  fertigstellen();
  await laufend;
  await fertig;
  assert.deepEqual(ereignisse, ["benachrichtigung", "sms", "mail", "geschrieben", "exit0"]);
});

test("ueberschreitet der Abschluss die Teilfrist: das letzte Schreiben folgt, Zeile erscheint, Gesamtfrist und exit(1) bleiben", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { abschluesse, ereignisse, logs, stoppen } = aufbau();
  const { finishCall } = offenerAbschluss(ereignisse);
  void abschluesse.umhuelle(finishCall)({ id: "c1" });
  const fertig = stoppen("SIGTERM");
  t.mock.timers.tick(TEILFRIST_MS - 1);
  await einTakt();
  assert.deepEqual(ereignisse, [], "vor der Teilfrist wird weiter gewartet");
  t.mock.timers.tick(1);
  await fertig;
  assert.deepEqual(ereignisse, ["geschrieben", "exit0"]);
  assert.ok(
    logs.includes("[shutdown] Teilfrist abgelaufen - 1 laufende Abschlüsse nicht abgewartet"),
    logs.join("\n"),
  );
  t.mock.timers.tick(GESAMTFRIST_MS - TEILFRIST_MS);
  assert.deepEqual(ereignisse, ["geschrieben", "exit0", "exit1"]);
});

test("ohne laufenden Abschluss: Ablauf unveraendert, keine Teilfrist-Zeile", async () => {
  const { ereignisse, logs, stoppen } = aufbau();
  await stoppen("SIGTERM");
  assert.deepEqual(ereignisse, ["geschrieben", "exit0"]);
  assert.ok(!logs.some((zeile) => zeile.includes("Abschlüsse")));
});

test("ein fertiger Abschluss zaehlt nicht mehr als laufend", async () => {
  const { abschluesse, ereignisse, logs, stoppen } = aufbau();
  await abschluesse.umhuelle(async () => {})({ id: "c1" });
  await stoppen("SIGTERM");
  assert.deepEqual(ereignisse, ["geschrieben", "exit0"]);
  assert.ok(!logs.some((zeile) => zeile.includes("Abschlüsse")));
});

test("endet der Abschluss mit Fehler: Fehler erreicht den Aufrufer, das Abschalten laeuft durch", async () => {
  const { abschluesse, ereignisse, stoppen } = aufbau();
  let scheitern;
  const gate = new Promise((_, reject) => (scheitern = reject));
  const laufend = abschluesse.umhuelle(() => gate)({ id: "c1" });
  const fehlerAmAufrufer = assert.rejects(laufend, /Zusammenfassung kaputt/);
  const fertig = stoppen("SIGTERM");
  await einTakt();
  scheitern(new Error("Zusammenfassung kaputt"));
  await fehlerAmAufrufer;
  await fertig;
  assert.deepEqual(ereignisse, ["geschrieben", "exit0"]);
});

test("umhuelle reicht Argumente und Ergebnis unveraendert durch", async () => {
  const { abschluesse } = aufbau();
  const ergebnis = await abschluesse.umhuelle(async (a, b) => ({ a, b }))("x", 2);
  assert.deepEqual(ergebnis, { a: "x", b: 2 });
});

const ANRUF = "call_ausfall_beim_abschalten";
const AUSFALL = "not-placed:invite-403";
const LAUFENDER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, provider, started_at)
  VALUES ($1, $2, 'tok_ausfall', 'outbound', 'active', '+15005550006', '+4915112340097', 'telnyx', now()::text)`;
const AUSFALLMELDUNG_SQL = "SELECT code, delivered_channels AS zugestellt_an FROM outage_alert";

test("Wird Hermes abgeschaltet, während die Ausfallmeldung zu einem gescheiterten Anruf unterwegs ist, endet es erst, wenn sie zugestellt und vermerkt ist", { timeout: 120_000 }, async (t) => {
  const db = await echteDatenbank(t);
  if (!db) return;
  const eingang = await starteBetterStackAttrappe({ halteErste: AUSFALL });
  t.after(() => eingang.close());
  const hermes = await starteHermesAufEchtemPostgres(db.adresse, {
    BETTERSTACK_ALERT_URL: eingang.url,
    OUTAGE_ALERT_WINDOW_MS: "3600000",
    OUTAGE_ALERT_MIN_FAILURES: "1",
    OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: "0",
  });
  t.after(() => hermes.stop());
  const datenbank = await db.verbinden();
  await datenbank.query(LAUFENDER_ANRUF_SQL, [ANRUF, BOOTSTRAP_TENANT_ID]);
  await uhrAnhalten(hermes);
  await abrufMitFrist(`${hermes.localUrl}/voice/status?callId=${ANRUF}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "failed", SipHangupCause: "403" }),
  });
  await warteBis(t, { quellen: [eingang.ereignisse] }, () => eingang.meldungen.some(({ id }) => id === AUSFALL));

  const beendet = warteAuf(() => "Ende des Hermes-Prozesses nach SIGTERM", async () => (await once(hermes.child, "exit"))[0]);
  hermes.child.kill("SIGTERM");
  await warteBis(t, { quellen: [hermes.ereignisse] }, () => hermes.stdout.includes("[shutdown] Signal SIGTERM"));
  await Promise.race([beendet, datenbankAntwortetWeiter({ sql: (text) => datenbank.query(text) })]);
  eingang.freigeben();

  const code = await beendet;
  const { rows: ausfallmeldungen } = await datenbank.query(AUSFALLMELDUNG_SQL);
  assert.deepEqual({ code, ausfallmeldungen }, { code: 0, ausfallmeldungen: [{ code: AUSFALL, zugestellt_an: "better-stack" }] });
});
