import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";
import { makePgStoreMitSperre, makePgTestStore } from "../pg-helpers.js";

const JETZT_MS = Date.parse("2026-11-14T12:00:00.000Z");

const { db, runner } = await makePgTestStore();

test("ausfall: offeneMarkerSchliessen wirft den Fehler der Datenbank weiter und schliesst dann nichts", async (t) => {
  t.mock.method(console, "error", () => {});
  await db.query("INSERT INTO outage_alert (id, code, first_seen_at, last_seen_at) VALUES ('otg_offen', 'treffer', $1, $1)", ["2026-11-14T08:00:00.000Z"]);
  const kaputtesRunner = {
    withClient: (fn) =>
      runner.withClient((client) =>
        fn({
          query: async () => {
            throw new Error("kaputt");
          },
          exec: client.exec,
        }),
      ),
  };
  const speicher = makePgStoreMitSperre(kaputtesRunner);
  await assert.rejects(
    speicherBereiche(speicher).ausfall.offeneMarkerSchliessen({ istZuSchliessen: () => true, nowMs: JETZT_MS }),
    /kaputt/,
  );
  const { rows } = await db.query("SELECT closed_at FROM outage_alert");
  assert.deepEqual(rows, [{ closed_at: null }]);
});
