import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";
import { eineVerbindungNacheinander } from "../gemeinsam/ausfall-speicher.js";
import { makePgStoreMitSperre, makePgTestStore } from "../pg-helpers.js";

const BUCKET = "not-placed:invite-403";
const NOW_MS = Date.parse("2026-08-27T16:45:00Z");
const NOW_ISO = new Date(NOW_MS).toISOString();
const ZEILEN_SQL = `SELECT code, last_seen_at, last_attempt_at, reported_at, delivered_channels, closed_at
  FROM outage_alert ORDER BY first_seen_at, code`;

const { db } = await makePgTestStore();
const runner = eineVerbindungNacheinander(db);
const echterSpeicher = makePgStoreMitSperre(runner);
await echterSpeicher.init();
const { ausfall } = speicherBereiche(echterSpeicher);

async function leeren() {
  await db.query("DELETE FROM outage_alert");
}

async function zeilen() {
  return (await db.query(ZEILEN_SQL)).rows;
}

const zeit = (wert) => (wert ? wert.toISOString() : null);

async function kaputterAusfall() {
  const zustand = { kaputt: false };
  const kaputtesRunner = {
    withClient: (fn) =>
      runner.withClient((client) =>
        fn({
          query: async (text, parameter) => {
            if (zustand.kaputt) throw new Error("kaputt");
            return client.query(text, parameter);
          },
          exec: client.exec,
        }),
      ),
  };
  const speicher = makePgStoreMitSperre(kaputtesRunner);
  await speicher.init();
  return { zustand, ausfall: speicherBereiche(speicher).ausfall };
}

test("ausfall: Reservieren aendert die Tabelle nur, wenn der Platz frei ist", async () => {
  await leeren();
  assert.equal(await ausfall.sendeplatzReservieren({ bucket: BUCKET, nowMs: NOW_MS, frei: () => false }), false);
  assert.deepEqual(await zeilen(), []);
  assert.equal(await ausfall.sendeplatzReservieren({ bucket: BUCKET, nowMs: NOW_MS, frei: (m) => m === undefined }), true);
  const [zeile, ...rest] = await zeilen();
  assert.equal(rest.length, 0);
  assert.equal(zeit(zeile.last_attempt_at), NOW_ISO);
  assert.equal(zeile.delivered_channels, null);
});

test("ausfall: Ist die Datenbank nicht erreichbar, lehnt jede schreibende Bereichsfunktion ab und es entsteht keine Zeile", async (t) => {
  await leeren();
  t.mock.method(console, "error", () => {});
  const { zustand, ausfall: kaputt } = await kaputterAusfall();
  zustand.kaputt = true;
  await assert.rejects(kaputt.alarmVersendet({ code: BUCKET, nowMs: NOW_MS, channels: [] }), /kaputt/);
  await assert.rejects(kaputt.sendeplatzReservieren({ bucket: BUCKET, nowMs: NOW_MS, frei: () => true }), /kaputt/);
  assert.deepEqual(await zeilen(), []);
});
