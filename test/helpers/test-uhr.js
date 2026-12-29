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

export async function uhrStellen(srv, zeitpunkt) {
  await assert.doesNotReject(
    srv.uhr.stellen(zeitpunkt),
    "die Starthilfe des Tests stellt mit uhr.stellen(zeitpunkt) die Zeitquelle des Kindprozesses auf einen festen Zeitpunkt und haelt sie dort an",
  );
}

export async function alleUhrenAnhalten(srv) {
  await srv.uhr.messuhrAnhalten();
  await uhrAnhalten(srv);
}

export async function zeitVergeht(srv, ms) {
  await srv.uhr.messuhrVorstellen(ms);
  await uhrVorstellen(srv, ms);
}
