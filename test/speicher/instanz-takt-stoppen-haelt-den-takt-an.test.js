import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { LEBENSZEICHEN_TAKT_MS } from "../../src/begriffe/speicher.ts";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const { speicher, db } = await oeffneFassadeAufTestdatenbank();

const lebendeInstanzen = async () => (await db.query("SELECT kennung FROM instanz_lebenszeichen")).rows;

function taktUeberGemockteUhr(t) {
  mock.timers.enable({ apis: ["setInterval"] });
  t.after(() => mock.timers.reset());
}

test("Lebenszeichen: nach stoppen() und abmelden() schreibt der Takt die Instanz auch nach der Taktzeit nicht wieder", async (t) => {
  taktUeberGemockteUhr(t);
  const takt = await speicher.starteInstanzTakt();
  assert.equal((await lebendeInstanzen()).length, 1, "der Start meldet die Instanz");

  await takt.stoppen();
  await takt.abmelden();
  assert.deepEqual(await lebendeInstanzen(), [], "abmelden loescht das Lebenszeichen");

  mock.timers.tick(LEBENSZEICHEN_TAKT_MS);
  await takt.stoppen();
  assert.deepEqual(
    await lebendeInstanzen(),
    [],
    "stoppen() loescht den Takt: nach der Taktzeit meldet er die abgemeldete Instanz nicht wieder",
  );
});

test("Lebenszeichen: ohne stoppen() meldet derselbe Takt die abgemeldete Instanz nach der Taktzeit wieder", async (t) => {
  taktUeberGemockteUhr(t);
  const takt = await speicher.starteInstanzTakt();
  t.after(() => takt.abmelden());
  await takt.abmelden();
  assert.deepEqual(await lebendeInstanzen(), [], "abmelden loescht das Lebenszeichen");

  mock.timers.tick(LEBENSZEICHEN_TAKT_MS);
  await takt.stoppen();
  assert.equal(
    (await lebendeInstanzen()).length,
    1,
    "der laufende Takt meldet die abgemeldete Instanz nach der Taktzeit wieder",
  );
});
