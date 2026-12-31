import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { LEBENSZEICHEN_TAKT_MS } from "../../src/begriffe/speicher.ts";
import { testdatenbankAenderungen } from "../gemeinsam/testdatenbank-instanz.js";
import { oeffneFassadeAufTestdatenbank, warteBis } from "../pg-helpers.js";

const { speicher, db } = await oeffneFassadeAufTestdatenbank();

const ZEITGRENZE_MS = 30_000;

const lebendeInstanzen = async () => (await db.query("SELECT kennung FROM instanz_lebenszeichen")).rows;

function taktUeberGemockteUhr(t) {
  mock.timers.enable({ apis: ["setInterval"] });
  t.after(() => mock.timers.reset());
}

test("Lebenszeichen: der laufende Takt meldet die Instanz immer wieder, nach stoppen() und abmelden() nicht mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  taktUeberGemockteUhr(t);
  const takt = await speicher.starteInstanzTakt();
  await takt.abmelden();
  mock.timers.tick(LEBENSZEICHEN_TAKT_MS);
  await warteBis(t, { quellen: [testdatenbankAenderungen] }, async () => (await lebendeInstanzen()).length === 1);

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
