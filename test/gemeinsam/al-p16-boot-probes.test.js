import test from "node:test";
import assert from "node:assert/strict";
import { capabilityProbeLines } from "../../src/boot.js";

const ANBIETER_SCHLUESSEL = "exa-al-p16-darf-nirgends-auftauchen";

const ALLES_AUS = {
  tenancy: { precallBriefingEnabled: false, consultEnabled: false, assistantContextEnabled: false },
  research: { researchEnabled: false, exaApiKey: "" },
};

test("Die Meldung selbst enthält den Recherche-Schlüssel nicht, auch ohne die Logmaske", () => {
  const zeilen = capabilityProbeLines({ ...ALLES_AUS, research: { researchEnabled: true, exaApiKey: ANBIETER_SCHLUESSEL } });
  assert.ok(!zeilen.join("\n").includes(ANBIETER_SCHLUESSEL), "der Schlüssel steht in einer Meldung");
});
