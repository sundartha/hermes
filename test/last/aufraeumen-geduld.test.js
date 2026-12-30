import assert from "node:assert/strict";
import { test } from "node:test";

import {
  anrufVon,
  AUSGEHEND,
  istGruen,
  laufeAufraeumen,
  OBERGRENZE_MIN,
  urteilVon,
} from "./aufraeumen-welt.js";
import { DATENBANK_KENNWORT } from "./bestand-adressen.js";

const FEHLERQUOTE = 5;
const TAKT_HOECHSTENS_MIN = 5;
const HAENGT = Object.freeze({ status: "active" });
const HAENGENDER_ANRUF = Object.freeze({ anrufe: { [AUSGEHEND]: HAENGT } });

test("Lastlauf aufraeumen: ist nach k6 schon alles beendet, wartet er nicht", async (t) => {
  const lauf = await laufeAufraeumen(t);
  if (!lauf) return;
  istGruen(lauf);
  assert.equal(lauf.gewartetMin, 0);
});

for (const minute of [6, OBERGRENZE_MIN - 1]) {
  test(`Lastlauf aufraeumen: endet der letzte Anruf erst ${minute} Minuten nach k6, wartet er so lange bei Fehlerquote 5, wird gruen und hoert dann auf`, async (t) => {
    const lauf = await laufeAufraeumen(t, {
      ...HAENGENDER_ANRUF,
      endetNachMin: { [anrufVon(AUSGEHEND)]: minute },
    });
    if (!lauf) return;
    istGruen(lauf);
    assert.ok(
      lauf.gewartetMin >= minute &&
        lauf.gewartetMin <= Math.min(OBERGRENZE_MIN, minute + TAKT_HOECHSTENS_MIN),
      `gewartet: ${lauf.gewartetMin} Minuten`,
    );
    assert.deepEqual(
      [...new Set(lauf.fehlerquoten)],
      [FEHLERQUOTE],
      "die Fehler bleiben an, solange er nachsieht",
    );
    assert.equal(lauf.fehlerquoteDanach, 0);
  });
}

test("Lastlauf aufraeumen: scheitert eine einzelne Abfrage der Datenbank, fragt er wieder und wird gruen", async (t) => {
  const lauf = await laufeAufraeumen(t, { stoerung: ({ abfrage }) => abfrage === 1 });
  if (!lauf) return;
  istGruen(lauf);
  assert.ok(
    lauf.gewartetMin > 0 && lauf.gewartetMin <= TAKT_HOECHSTENS_MIN,
    `gewartet: ${lauf.gewartetMin} Minuten`,
  );
});

test("Lastlauf aufraeumen: antwortet die Datenbank am Ende nicht mehr, ist er nicht gruen, und die Meldung verraet ihr Kennwort nicht", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    ...HAENGENDER_ANRUF,
    endetNachMin: { [anrufVon(AUSGEHEND)]: 20 },
    stoerung: ({ minute }) => minute >= 10,
  });
  if (!lauf) return;
  const meldung = lauf.abbruch ?? urteilVon(lauf).gruende.join(" | ");
  assert.notEqual(lauf.urteil?.gruen, true);
  assert.match(meldung, /datenbank/i);
  assert.ok(!meldung.includes(DATENBANK_KENNWORT), meldung);
  assert.equal(lauf.gewartetMin, OBERGRENZE_MIN);
  assert.equal(lauf.fehlerquoteDanach, 0);
});
