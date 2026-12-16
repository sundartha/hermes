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

test("PLATFORM_SPEND_WARN_PERCENT>0 + leerer PLATFORM_ALERT_SMS_TO verweigert den Boot", () => {
  withConfigOverrides({ ...REQUIRED_OK, platformSpendWarnPercent: 80, platformAlertSmsTo: "" }, () => {
    let ok;
    fehlerausgabeVon(() => {
      ok = assertConfig();
    });
    assert.equal(
      ok,
      false,
      "eine Fruehwarnung ohne Empfaenger ist keine Sicherung - der Boot bricht FATAL ab",
    );
  });
});

test("Warnschwelle 0 (Warnung bewusst aus) + leerer Kanal bootet weiter", () => {
  withConfigOverrides({ ...REQUIRED_OK, platformSpendWarnPercent: 0, platformAlertSmsTo: "" }, () => {
    assert.equal(assertConfig(), true, "ohne scharfe Warnung fehlt kein Empfaenger");
  });
});

test("besetzter Kanal + Warnschwelle 80 bootet", () => {
  withConfigOverrides(
    { ...REQUIRED_OK, platformSpendWarnPercent: 80, platformAlertSmsTo: "+15005550006" },
    () => {
      assert.equal(assertConfig(), true);
    },
  );
});

test("die Abbruchmeldung nennt PLATFORM_ALERT_SMS_TO und die Abhilfe", () => {
  withConfigOverrides({ ...REQUIRED_OK, platformSpendWarnPercent: 80, platformAlertSmsTo: "" }, () => {
    const logs = fehlerausgabeVon(() => assertConfig()).join("\n");
    assert.match(logs, /PLATFORM_ALERT_SMS_TO/, "der Operator muss die Stellschraube erfahren");
    assert.match(logs, /PLATFORM_SPEND_WARN_PERCENT=0/, "die Abhilfe steht in der Meldung");
  });
});
