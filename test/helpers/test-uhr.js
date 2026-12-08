import assert from "node:assert/strict";

function testUhrVon(srv) {
  assert.equal(
    typeof srv.uhr?.anhalten,
    "function",
    "starteHermesAufPglite liefert eine Test-Uhr mit anhalten(), die die Zeitquelle des Kindprozesses anhaelt",
  );
  assert.equal(
    typeof srv.uhr?.vorstellen,
    "function",
    "starteHermesAufPglite liefert eine Test-Uhr mit vorstellen(ms), die die angehaltene Zeitquelle vorstellt",
  );
  return srv.uhr;
}

export const uhrAnhalten = (srv) => testUhrVon(srv).anhalten();

export const uhrVorstellen = (srv, ms) => testUhrVon(srv).vorstellen(ms);
