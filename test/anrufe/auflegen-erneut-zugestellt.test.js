import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { speichernDesEndes, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { endeVon, legeAuf, starteWelt, verbunden } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };

let welt;

before(async () => {
  welt = await starteWelt();
}, START);

after(() => welt?.stop());

test("Meldet Telnyx beide Leitungen gleichzeitig als aufgelegt und scheitert das erste Speichern des Endes, bestätigt Hermes beide Meldungen spätestens bei der zweiten Zustellung und bucht den Anruf einmal", GRENZE, async (t) => {
  const id = await verbunden(welt, "call_auflegen_erneut_zugestellt");
  const stoerung = await stoereDatenbank(t, welt.srv.sql, { ...speichernDesEndes(id), hoechstens: 1 });

  await legeAuf(welt, id);

  assert.equal(await stoerung.treffer(), 1, "Vorbedingung: Das Speichern des Endes ist genau einmal gescheitert");
  const { status, buchungen } = await endeVon(welt, id);
  assert.deepEqual({ status, buchungen }, { status: "completed", buchungen: 1 });
});
