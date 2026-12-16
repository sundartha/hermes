import assert from "node:assert/strict";
import { test } from "node:test";

import { allowedPrivateNumberCodes, homeCountryCode } from "../../src/begriffe/rufnummern.ts";

const NANP_GEBIETE = [
  "US",
  "CA",
  "AG",
  "AI",
  "AS",
  "BB",
  "BM",
  "BS",
  "DM",
  "DO",
  "GD",
  "GU",
  "JM",
  "KN",
  "KY",
  "LC",
  "MP",
  "MS",
  "PR",
  "SX",
  "TC",
  "TT",
  "VC",
  "VG",
  "VI",
];

const NANP_NUMMER = "+15005550006";
const DEUTSCHE_NUMMER = "+491713920012";

for (const land of NANP_GEBIETE) {
  test(`NANP-Gebiet ${land}: erlaubte Vorwahl der eigenen Nummer ist +1, auch klein geschrieben`, () => {
    assert.deepEqual(allowedPrivateNumberCodes(land), ["+1"], `${land} muss als NANP-Land nur +1 erlauben`);
    assert.deepEqual(
      allowedPrivateNumberCodes(land.toLowerCase()),
      ["+1"],
      `${land.toLowerCase()} muss als NANP-Land nur +1 erlauben`,
    );
  });

  test(`NANP-Gebiet ${land}: eine +1-Nummer vor einer +49-Nummer ist die Heimatvorwahl, auch klein geschrieben`, () => {
    assert.equal(
      homeCountryCode([NANP_NUMMER, DEUTSCHE_NUMMER], land),
      "+1",
      `Mandant in ${land} muss +1 als Heimatvorwahl bekommen`,
    );
    assert.equal(
      homeCountryCode([NANP_NUMMER, DEUTSCHE_NUMMER], land.toLowerCase()),
      "+1",
      `Mandant in ${land.toLowerCase()} muss +1 als Heimatvorwahl bekommen`,
    );
  });
}
