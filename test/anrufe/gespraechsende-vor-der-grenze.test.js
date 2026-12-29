import assert from "node:assert/strict";
import { test } from "node:test";

import { gespraechsendeVorDerGrenze, zeitenLautElevenLabs } from "../../src/anrufe/elevenlabs-waehlt.ts";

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

const GESTARTET_UM = "2026-06-01T10:00:00.400Z";
const unixSekunden = (iso) => Date.parse(iso) / 1_000;

const OHNE_GEMELDETES_ABHEBEN = [
  {
    fall: "Nennt ElevenLabs Annahme und Beginn, gilt die Annahme als Abheben",
    zeiten: { call_duration_secs: 120, accepted_time_unix_secs: unixSekunden("2026-06-01T10:00:05Z"), start_time_unix_secs: unixSekunden("2026-06-01T10:00:00Z") },
    erwartet: { abgehobenUm: "2026-06-01T10:00:05.000Z", beendetUm: "2026-06-01T10:02:05.000Z" },
  },
  {
    fall: "Nennt ElevenLabs keine Annahme, gilt der Beginn des Gesprächs als Abheben",
    zeiten: { call_duration_secs: 120, accepted_time_unix_secs: null, start_time_unix_secs: unixSekunden("2026-06-01T10:00:05Z") },
    erwartet: { abgehobenUm: "2026-06-01T10:00:05.000Z", beendetUm: "2026-06-01T10:02:05.000Z" },
  },
  {
    fall: "Liegt die auf ganze Sekunden gerundete Annahme vor dem Start des Anrufs, gilt der Start als Abheben",
    zeiten: { call_duration_secs: 120, accepted_time_unix_secs: unixSekunden("2026-06-01T10:00:00Z"), start_time_unix_secs: unixSekunden("2026-06-01T10:00:00Z") },
    erwartet: { abgehobenUm: "2026-06-01T10:00:00.400Z", beendetUm: "2026-06-01T10:02:00.400Z" },
  },
  {
    fall: "Reicht das Gespräch über die Grenze, endet es an der Grenze",
    zeiten: { call_duration_secs: 7200, accepted_time_unix_secs: unixSekunden("2026-06-01T10:00:05Z"), start_time_unix_secs: unixSekunden("2026-06-01T10:00:00Z") },
    erwartet: { abgehobenUm: "2026-06-01T10:00:05.000Z", beendetUm: "2026-06-01T12:00:00.000Z" },
  },
];

for (const { fall, zeiten, erwartet } of OHNE_GEMELDETES_ABHEBEN)
  test(`Telnyx hat das Abheben nie gemeldet, ElevenLabs kennt aber ein fertiges Gespräch: ${fall}`, () => {
    const call = { startedAt: GESTARTET_UM, answeredAt: null };
    assert.deepEqual(zeitenLautElevenLabs({ call, grenzeUm: GRENZE_UM, gespraech: { status: "done", metadata: zeiten } }), erwartet);
  });
