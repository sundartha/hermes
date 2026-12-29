import assert from "node:assert/strict";
import { test } from "node:test";

import { imHintergrund } from "../../src/utils/eingang.ts";
import { bisDatenbankRuhig, makePgTestStore } from "../pg-helpers.js";

test("bisDatenbankRuhig endet erst, wenn die Hintergrundarbeit fertig ist, auch wenn gerade keine Datenbankabfrage läuft", async () => {
  const { runner } = await makePgTestStore();
  await bisDatenbankRuhig(runner);
  const { promise: stripeAntwortet, resolve: antworten } = Promise.withResolvers();
  const ablauf = [];
  imHintergrund(async () => {
    await stripeAntwortet;
    ablauf.push("Hintergrundarbeit fertig");
  }, assert.ifError);

  const ruhig = bisDatenbankRuhig(runner).then(() => ablauf.push("Datenbank ruhig"));
  for (let runde = 0; runde < 5; runde += 1) await new Promise((weiter) => setImmediate(weiter));
  antworten();
  await ruhig;

  assert.deepEqual(ablauf, ["Hintergrundarbeit fertig", "Datenbank ruhig"]);
});
