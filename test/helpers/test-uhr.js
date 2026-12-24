import assert from "node:assert/strict";

export async function uhrAnhalten(srv) {
  await assert.doesNotReject(
    srv.uhr.anhalten(),
    "die Starthilfe des Tests haelt mit uhr.anhalten() die Zeitquelle des Kindprozesses an (steuereTestUhr aus src/utils/zeitquelle.ts)",
  );
}

export async function uhrVorstellen(srv, ms) {
  await assert.doesNotReject(
    srv.uhr.vorstellen(ms),
    "die Starthilfe des Tests stellt mit uhr.vorstellen(ms) die angehaltene Zeitquelle des Kindprozesses vor",
  );
}
