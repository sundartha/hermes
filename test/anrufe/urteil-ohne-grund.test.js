import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";

function urteilMit(summarizeCall) {
  const beendet = [];
  const finishCall = async (call) => {
    beendet.push(call.id);
    return "fertig";
  };
  const mitUrteil = elevenlabsOutbound().mitAuftragsurteil({ finishCall, summarizeCall });
  const call = { id: "call_urteil", status: "completed", costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI };
  return { beendet, lauf: () => mitUrteil(call) };
}

test("Lehnt die Zusammenfassung ohne Grund ab, schliesst der Anruf ab und eine Zeile steht im Log", async () => {
  for (const grund of [null, undefined]) {
    const { beendet, lauf } = urteilMit(() => Promise.reject(grund));
    let ergebnis;

    const fehler = await fehlerausgabeVonAsync(async () => {
      ergebnis = await lauf();
    });

    assert.deepEqual(fehler, ["[summary] undefined"]);
    assert.equal(ergebnis, "fertig");
    assert.deepEqual(beendet, ["call_urteil"]);
  }
});

test("Lehnt die Zusammenfassung mit Fehler oder Text ab, bleibt die Zeile wie bisher und der Abschluss laeuft", async () => {
  const tabelle = [[new Error("Modell weg"), "[summary] Modell weg"], ["nur Text", "[summary] undefined"]];
  for (const [grund, zeile] of tabelle) {
    const { beendet, lauf } = urteilMit(() => Promise.reject(grund));

    const fehler = await fehlerausgabeVonAsync(lauf);

    assert.deepEqual(fehler, [zeile]);
    assert.deepEqual(beendet, ["call_urteil"]);
  }
});
