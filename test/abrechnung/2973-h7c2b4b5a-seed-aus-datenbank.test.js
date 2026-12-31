import assert from "node:assert/strict";
import { test } from "node:test";

import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";
import {
  applyReviewerSeedAndPersist,
} from "../../scripts/lib/reviewer-demo-seed.mjs";

const REVIEWER_TENANT = "tenant_reviewer_2973";
const LESEFEHLER = "Lesen der Anrufe gesperrt";
const ENDED_AT = "2026-01-01T00:00:00.000Z";

function runnerFuer(db, sperre) {
  return {
    withClient: (fn) =>
      fn({
        query: (text, params) => {
          if (sperre.aktiv && /FROM call\b/.test(text))
            return Promise.reject(new Error(LESEFEHLER));
          return db.query(text, params);
        },
        exec: (sql) => db.exec(sql),
      }),
  };
}

async function instanzMitLesesperre() {
  const { store: start, db } = await makePgTestStore();
  await legeMandantAn(start, REVIEWER_TENANT);
  const sperre = { aktiv: false };
  const store = makePgStore(runnerFuer(db, sperre));
  await store.init();
  return { store, db, sperre };
}

const anzahlAnrufe = async (db) =>
  (await db.query(`SELECT id FROM call WHERE tenant_id = $1`, [REVIEWER_TENANT])).rows.length;

test("Ein Lesefehler beim Lesen der Anrufe lehnt den Seed ab und schreibt keine Zeile", async () => {
  const { store, db, sperre } = await instanzMitLesesperre();
  sperre.aktiv = true;
  await assert.rejects(
    applyReviewerSeedAndPersist(store, REVIEWER_TENANT, ENDED_AT),
    /Lesen der Anrufe gesperrt/,
  );
  sperre.aktiv = false;
  assert.equal(await anzahlAnrufe(db), 0);
});
