import assert from "node:assert/strict";
import { test } from "node:test";

import { hatZustimmung, zustimmungsEintrag } from "../../src/kundenkonto/kauf-entscheidung.ts";

test("Die Zustimmung bekommt an der Kasse einen eigenen Eintrag: Der Name nennt den Zeitpunkt, der Wert den Wortlaut", () => {
  assert.deepEqual(zustimmungsEintrag("Ich verlange den sofortigen Beginn.", new Date("2026-12-29T18:00:00.000Z")), {
    "zustimmung_2026-12-29T18:00:00.000Z": "Ich verlange den sofortigen Beginn.",
  });
});

for (const { fall, metadata, festgehalten } of [
  { fall: "ein Eintrag mit Zeitpunkt", metadata: { kauf_ohne_konto: "1", "zustimmung_2026-12-29T18:00:00.000Z": "Ich verlange den sofortigen Beginn." }, festgehalten: true },
  { fall: "die frühere Form mit zwei festen Namen", metadata: { kauf_ohne_konto: "1", zustimmung_wortlaut: "Ich verlange den sofortigen Beginn.", zustimmung_am: "2026-12-24T18:00:00.000Z" }, festgehalten: true },
  { fall: "nur andere Merkmale", metadata: { kauf_ohne_konto: "1", alarm_abo_unklar: "1" }, festgehalten: false },
  { fall: "gar nichts", metadata: {}, festgehalten: false },
]) {
  test(`An der bezahlten Kasse steht ${fall}: Die Zustimmung des Käufers ist ${festgehalten ? "festgehalten" : "nicht festgehalten"}`, () => {
    assert.equal(hatZustimmung(metadata), festgehalten);
  });
}
