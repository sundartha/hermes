import assert from "node:assert/strict";
import { test } from "node:test";

import { config, assertConfig } from "../../src/config.ts";
import { makeConfigOverrides, CONFIG_REQUIRED_OK } from "../helpers.js";
import { mitPflichtwertenInDerUmgebung } from "../helpers/pflicht-umgebung.js";

const withConfigOverrides = mitPflichtwertenInDerUmgebung(makeConfigOverrides(config).withConfigOverrides);

const MIT_ALARMKANAL = {
  ...CONFIG_REQUIRED_OK,
  platformAlertSmsTo: "+15005550006",
};

const FAELLE = [
  [1, true],
  [100, true],
  [0, false],
  [-1, false],
  [-100, false],
  [0.5, false],
  [1.5, false],
  [NaN, false],
  [Infinity, false],
];

for (const [cents, erwartet] of FAELLE) {
  test(`Einrichtungsgebuehr ${cents} Cent: Start ${erwartet ? "erlaubt" : "gesperrt"}`, () => {
    withConfigOverrides({ ...MIT_ALARMKANAL, numberSetupFeeCents: cents }, () => {
      assert.equal(assertConfig(), erwartet, "nur eine ganzzahlige Einrichtungsgebuehr > 0 laesst den Start zu");
    });
  });
}
