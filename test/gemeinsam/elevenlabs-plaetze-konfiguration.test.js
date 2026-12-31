import assert from "node:assert/strict";
import { test } from "node:test";

import { rohwerteStore } from "../../src/konfiguration/rohwerte-store.ts";
import { umgebungMit } from "../../src/konfiguration/umgebung.ts";

function plaetzeAus(umgebung) {
  const fehler = [];
  const { elevenLabsPlaetze, elevenLabsPlaetzeReserve } = rohwerteStore(umgebung, umgebungMit(fehler, umgebung));
  return { fehler, plaetze: elevenLabsPlaetze, reserve: elevenLabsPlaetzeReserve };
}

for (const { fall, umgebung, plaetze, reserve } of [
  { fall: "ohne Angabe", umgebung: {}, plaetze: 6, reserve: 2 },
  { fall: "10 Plätze ohne Reserve", umgebung: { ELEVENLABS_PLAETZE: "10" }, plaetze: 10, reserve: 2 },
  { fall: "3 Plätze, Reserve 1", umgebung: { ELEVENLABS_PLAETZE: "3", ELEVENLABS_PLAETZE_RESERVE: "1" }, plaetze: 3, reserve: 1 },
  { fall: "3 Plätze ohne Reserve", umgebung: { ELEVENLABS_PLAETZE: "3" }, plaetze: 3, reserve: 2 },
  { fall: "1 Platz, Reserve 0, das Minimum", umgebung: { ELEVENLABS_PLAETZE: "1", ELEVENLABS_PLAETZE_RESERVE: "0" }, plaetze: 1, reserve: 0 },
]) {
  test(`ElevenLabs-Plätze, ${fall}: Hermes rechnet mit ${plaetze} Plätzen und Reserve ${reserve}`, () => {
    assert.deepEqual(plaetzeAus(umgebung), { fehler: [], plaetze, reserve });
  });
}

for (const { fall, umgebung, meldung } of [
  { fall: "0 Plätze", umgebung: { ELEVENLABS_PLAETZE: "0" }, meldung: /^ELEVENLABS_PLAETZE=/ },
  { fall: "Plätze abc", umgebung: { ELEVENLABS_PLAETZE: "abc" }, meldung: /^ELEVENLABS_PLAETZE=/ },
  { fall: "2.5 Plätze", umgebung: { ELEVENLABS_PLAETZE: "2.5" }, meldung: /^ELEVENLABS_PLAETZE=/ },
  { fall: "Reserve -1", umgebung: { ELEVENLABS_PLAETZE_RESERVE: "-1" }, meldung: /^ELEVENLABS_PLAETZE_RESERVE=/ },
  { fall: "Reserve abc", umgebung: { ELEVENLABS_PLAETZE_RESERVE: "abc" }, meldung: /^ELEVENLABS_PLAETZE_RESERVE=/ },
  { fall: "2 Plätze, die Standard-Reserve 2 ist nicht kleiner", umgebung: { ELEVENLABS_PLAETZE: "2" }, meldung: /^ELEVENLABS_PLAETZE_RESERVE=2 .*ELEVENLABS_PLAETZE=2/ },
  { fall: "2 Plätze, Reserve 2", umgebung: { ELEVENLABS_PLAETZE: "2", ELEVENLABS_PLAETZE_RESERVE: "2" }, meldung: /^ELEVENLABS_PLAETZE_RESERVE=2 .*ELEVENLABS_PLAETZE=2/ },
  { fall: "2 Plätze, Reserve 3", umgebung: { ELEVENLABS_PLAETZE: "2", ELEVENLABS_PLAETZE_RESERVE: "3" }, meldung: /^ELEVENLABS_PLAETZE_RESERVE=3 .*ELEVENLABS_PLAETZE=2/ },
]) {
  test(`ElevenLabs-Plätze, ${fall}: Hermes meldet genau diesen Fehler mit dem Namen der Einstellung`, () => {
    const { fehler } = plaetzeAus(umgebung);
    assert.equal(fehler.length, 1, `genau eine Meldung, waren: ${fehler.join(" | ")}`);
    assert.match(fehler[0], meldung);
  });
}
