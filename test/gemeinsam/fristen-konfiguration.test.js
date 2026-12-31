import { test } from "node:test";
import assert from "node:assert/strict";
import { rohwerteFristen } from "../../src/konfiguration/rohwerte-safety.ts";
import { umgebungMit } from "../../src/konfiguration/umgebung.ts";

const VARIABLEN = ["FRISTEN_TAKT_MS", "FRISTEN_LIMIT_JE_MANDANT", "AUFLEGEN_ERNEUT_MS"];

for (const { fall, umgebung, takt, limit, erneut, beanstandet = [] } of [
  { fall: "ohne Angabe gelten die Standardwerte", umgebung: [], takt: 15000, limit: 20, erneut: 10000 },
  { fall: "der kleinste Wert 1 gilt", umgebung: ["1", "1", "1"], takt: 1, limit: 1, erneut: 1 },
  { fall: "ein Wert im Bereich gilt", umgebung: ["5000", "5", "50"], takt: 5000, limit: 5, erneut: 50 },
  { fall: "0 wird beanstandet", umgebung: ["0", "0", "0"], takt: 15000, limit: 20, erneut: 10000, beanstandet: VARIABLEN },
  { fall: "der größte Wert gilt", umgebung: ["15000", "1000", "60000"], takt: 15000, limit: 1000, erneut: 60000 },
  { fall: "ein größerer Wert wird gekappt", umgebung: ["15001", "1001", "60001"], takt: 15000, limit: 1000, erneut: 60000 },
]) {
  test(`Takt der Fristen, Limit je Kunde und Abstand zum erneuten Auflegen: ${fall}`, () => {
    const env = Object.fromEntries(umgebung.map((wert, stelle) => [VARIABLEN[stelle], wert]));
    const fehler = [];
    assert.deepEqual(rohwerteFristen(env, umgebungMit(fehler, env)), {
      fristenTaktMs: takt,
      fristenLimitJeMandant: limit,
      auflegenErneutMs: erneut,
    });
    assert.deepEqual(fehler.map((zeile) => VARIABLEN.find((name) => zeile.includes(name))), beanstandet);
  });
}
