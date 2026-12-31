import assert from "node:assert/strict";
import { test } from "node:test";

import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";
import { applyReviewerSeedAndPersist } from "../../scripts/lib/reviewer-demo-seed.mjs";

const REVIEWER_TENANT = "tenant_reviewer_5774";
const ENDED_AT = "2026-01-01T00:00:00.000Z";

test("Lässt sich das Ende eines Beispielanrufs nicht speichern, meldet der Seed genau diesen Fehler statt Erfolg", async (t) => {
  const { store: start, runner, db } = await makePgTestStore();
  await legeMandantAn(start, REVIEWER_TENANT);
  const store = makePgStore(runner);
  await store.init();
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), {
    tabelle: "call",
    bei: "UPDATE",
    wenn: "NEW.ended_at IS DISTINCT FROM OLD.ended_at",
  });

  await assert.rejects(applyReviewerSeedAndPersist(store, REVIEWER_TENANT, ENDED_AT), { message: stoerung.meldung });
  await stoerung.beheben();
});
