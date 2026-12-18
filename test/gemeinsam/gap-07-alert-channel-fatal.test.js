import { test } from "node:test";
import assert from "node:assert/strict";
import { config, assertConfig } from "../../src/config.ts";
import { makeConfigOverrides, CONFIG_REQUIRED_OK } from "../helpers.js";
import { mitPflichtwertenInDerUmgebung } from "../helpers/pflicht-umgebung.js";
import { fehlerausgabeVon } from "../gemeinsam/fehlerausgabe.js";

const withConfigOverrides = mitPflichtwertenInDerUmgebung(makeConfigOverrides(config).withConfigOverrides);

const REQUIRED_OK = {
  ...CONFIG_REQUIRED_OK,
  outageAlertWindowMs: 0,
};

test("leerer PLATFORM_ALERT_SMS_TO bei OUTAGE_ALERT_WINDOW_MS=0 verweigert den Boot nicht (die Warnschwelle entfaellt)", () => {
  withConfigOverrides({ ...REQUIRED_OK, platformAlertSmsTo: "" }, () => {
    let ok;
    fehlerausgabeVon(() => {
      ok = assertConfig();
    });
    assert.equal(
      ok,
      true,
      "ohne Warnschwelle der Plattform-Ausgaben fehlt kein Empfaenger, der Boot laeuft weiter",
    );
  });
});

test("besetzter Kanal bootet", () => {
  withConfigOverrides({ ...REQUIRED_OK, platformAlertSmsTo: "+15005550006" }, () => {
    assert.equal(assertConfig(), true);
  });
});
