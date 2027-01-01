import assert from "node:assert/strict";
import { test } from "node:test";

import { stagingUrteil } from "../../tools/deploy-weg/herkunft.mjs";
import { JOBS_EINES_LAUFS } from "../helpers/github-fuer-ausrollen.js";

for (const [fall, arten, erwartet] of [
  ["Staging wurde geprüft und war grün", ["gruen"], "gruen"],
  ["Staging wurde geprüft und war rot", ["rot"], "rot"],
  ["der Staging-Job wurde übersprungen", ["uebersprungen"], "kein_beweis"],
  ["der Lauf war nur eine Alarmprobe, der Job ist grün und die Prüfung übersprungen", ["alarmprobe"], "kein_beweis"],
  ["die Prüfung wurde abgebrochen", ["abgebrochen"], "kein_beweis"],
  ["es gibt keinen Lauf", [], "kein_beweis"],
  ["der neueste Lauf wurde übersprungen, der davor war grün", ["uebersprungen", "gruen"], "gruen"],
  ["der neueste Lauf war eine Alarmprobe, der davor war rot", ["alarmprobe", "rot"], "rot"],
  ["der neueste Lauf wurde abgebrochen, der davor war grün", ["abgebrochen", "gruen"], "gruen"],
  ["der neueste Lauf prüft noch, der davor war grün", ["laufend", "gruen"], "gruen"],
  ["der neueste Lauf war rot, der davor grün", ["rot", "gruen"], "rot"],
  ["der neueste Lauf war grün, der davor rot", ["gruen", "rot"], "gruen"],
]) {
  test(`Staging-Urteil über einen Commit ist ${erwartet}, wenn gilt: ${fall}`, () => {
    assert.equal(stagingUrteil(arten.map((art) => ({ jobs: JOBS_EINES_LAUFS[art] }))), erwartet);
  });
}
