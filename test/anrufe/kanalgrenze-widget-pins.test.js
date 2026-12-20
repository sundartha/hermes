import { test } from "node:test";
import assert from "node:assert/strict";
import { ausKarte } from "../helpers/anrufkarte-quelle.js";

const AUSGELASTET = "at-capacity";
const AUSGELASTET_BESCHRIFTUNG = "At capacity";

test("[NIE3] die Karte call hat fuer at-capacity die Beschriftung At capacity", async () => {
  const beschriftungen = await ausKarte("konstanten", "FAILURE_REASON_LABELS");
  assert.equal(beschriftungen[AUSGELASTET], AUSGELASTET_BESCHRIFTUNG);
});
