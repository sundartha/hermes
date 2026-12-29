import assert from "node:assert/strict";
import { test } from "node:test";

import { gespraechsendeVorDerGrenze } from "../../src/anrufe/elevenlabs-waehlt.ts";

const ABGEHOBEN_UM = "2026-06-01T10:00:00.000Z";
const GRENZE_UM = "2026-06-01T12:00:00.000Z";

const TABELLE = [
  { fall: "fertig nach 120 Sekunden", gespraech: { status: "done", metadata: { call_duration_secs: 120 } }, ende: "2026-06-01T10:02:00.000Z" },
  { fall: "nach 120 Sekunden mit einem Fehler abgebrochen", gespraech: { status: "failed", metadata: { call_duration_secs: 120 } }, ende: "2026-06-01T10:02:00.000Z" },
  { fall: "fertig nach 0 Sekunden", gespraech: { status: "done", metadata: { call_duration_secs: 0 } }, ende: "2026-06-01T10:00:00.000Z" },
  { fall: "fertig eine Sekunde vor der Grenze", gespraech: { status: "done", metadata: { call_duration_secs: 7199 } }, ende: "2026-06-01T11:59:59.000Z" },
  { fall: "fertig genau an der Grenze", gespraech: { status: "done", metadata: { call_duration_secs: 7200 } }, ende: null },
  { fall: "fertig nach 9000 Sekunden, also hinter der Grenze", gespraech: { status: "done", metadata: { call_duration_secs: 9000 } }, ende: null },
  { fall: "noch im Gespräch", gespraech: { status: "in-progress", metadata: { call_duration_secs: null } }, ende: null },
  { fall: "noch im Gespräch, mit einer Zwischendauer", gespraech: { status: "in-progress", metadata: { call_duration_secs: 120 } }, ende: null },
  { fall: "fertig, aber mit leerer Dauer", gespraech: { status: "done", metadata: { call_duration_secs: null } }, ende: null },
  { fall: "fertig, aber ohne Angaben zum Gespräch", gespraech: { status: "done" }, ende: null },
  { fall: "nicht lesbar", gespraech: null, ende: null },
];

for (const { fall, gespraech, ende } of TABELLE)
  test(`Abgehoben um 10:00 Uhr, Grenze um 12:00 Uhr, das Gespräch ist bei ElevenLabs ${fall}: ${ende ? `Das Gespräch endete um ${ende}` : "Es gilt die Grenze"}`, () => {
    assert.equal(gespraechsendeVorDerGrenze({ abgehobenUm: ABGEHOBEN_UM, grenzeUm: GRENZE_UM, gespraech }), ende);
  });
