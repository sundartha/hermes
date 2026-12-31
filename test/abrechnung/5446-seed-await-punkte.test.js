import assert from "node:assert/strict";
import { test } from "node:test";

import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";
import {
  REVIEWER_SEED_CALLS,
  applyReviewerSeedAndPersist,
} from "../../scripts/lib/reviewer-demo-seed.mjs";

const REVIEWER_TENANT = "tenant_reviewer_5446";
const ENDED_AT = "2026-01-01T00:00:00.000Z";
const EIN_PUNKT = REVIEWER_SEED_CALLS[0].actionItems[0];
const ZWEITER_PUNKT = REVIEWER_SEED_CALLS[1].actionItems[0];

async function geseedeterStore() {
  const { store: start, db, runner } = await makePgTestStore();
  await legeMandantAn(start, REVIEWER_TENANT);
  const store = makePgStore(runner);
  await store.init();
  await applyReviewerSeedAndPersist(store, REVIEWER_TENANT, ENDED_AT);
  return { db, runner };
}

async function ohnePunkteNeuGeoeffnet(texte) {
  const { db, runner } = await geseedeterStore();
  await db.query(`DELETE FROM action_item WHERE tenant_id = $1 AND text = ANY($2)`, [
    REVIEWER_TENANT,
    texte,
  ]);
  const store = makePgStore(runner);
  await store.init();
  return { db, store };
}

test("Steht ein Beispielpunkt schon in anderer Schreibweise in der Liste, legt der Seed ihn nicht noch einmal an und zählt ihn nicht als angelegt", async () => {
  const { db, store } = await ohnePunkteNeuGeoeffnet([ZWEITER_PUNKT]);
  await db.query("UPDATE action_item SET text = upper(text) WHERE tenant_id = $1 AND text = $2", [REVIEWER_TENANT, EIN_PUNKT]);

  assert.deepEqual(await applyReviewerSeedAndPersist(store, REVIEWER_TENANT, ENDED_AT), {
    callsCreated: 0,
    itemsCreated: 1,
  });

  const { rows } = await db.query("SELECT text FROM action_item WHERE tenant_id = $1 AND upper(text) = upper($2)", [REVIEWER_TENANT, EIN_PUNKT]);
  assert.deepEqual(rows.map(({ text }) => text), [EIN_PUNKT.toUpperCase()], "der Punkt steht genau einmal in der Liste");
});

test("Lässt sich ein Beispielpunkt nicht speichern, scheitert der Seed mit diesem Fehler", async (t) => {
  const { db, store } = await ohnePunkteNeuGeoeffnet([EIN_PUNKT]);
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "action_item", bei: "INSERT" });

  await assert.rejects(applyReviewerSeedAndPersist(store, REVIEWER_TENANT, ENDED_AT), { message: stoerung.meldung });

  await stoerung.beheben();
});
