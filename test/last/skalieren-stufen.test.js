import assert from "node:assert/strict";
import { test } from "node:test";

import { naechsteStufe } from "../../scripts/last/skalieren.mjs";

const NICHT_GEMESSEN = undefined;
const ENDE = undefined;

for (const [server, datenbankCpuProzent, verloreneAnrufe, erwartet] of [
  [[2], 85, 0, 140],
  [[2], NICHT_GEMESSEN, 0, 140],
  [[2, 3], 60, 0, 120],
  [[2, 3], 85, 0, 120],
  [[3, 4], 60, 0, 120],
  [[2, 4], 60, 0, 120],
  [[3], 79, 0, 140],
  [[3], 80, 0, ENDE],
  [[3], NICHT_GEMESSEN, 0, ENDE],
  [[3, 2], 85, 0, 140],
  [[3, 2, 3], 85, 0, 140],
  [[4], 60, 0, ENDE],
  [[4, 3], 60, 0, 140],
  [[2], 60, 1, ENDE],
  [[2, 3], 60, 1, ENDE],
  [[2], 60, NICHT_GEMESSEN, ENDE],
  [[2, 3], 60, NICHT_GEMESSEN, ENDE],
]) {
  const datenbank = datenbankCpuProzent === NICHT_GEMESSEN ? "nicht gemessener Datenbank" : `Datenbank bei ${datenbankCpuProzent} %`;
  test(`Skalieren: nach 120 Anrufen je Minute mit ${server.join(", dann ")} Servern, ${datenbank} und ${verloreneAnrufe ?? "nicht gemessenen"} verlorenen Anrufen ${erwartet === ENDE ? "endet der Anstieg" : `folgt eine Stufe mit ${erwartet}`}`, () => {
    assert.equal(naechsteStufe({ rate: 120, nummer: 2, server, datenbankCpuProzent, verloreneAnrufe }), erwartet);
  });
}

for (const [fall, stufe, erwartet] of [
  ["nach der höchsten Stufe ohne weiteren Server endet der Anstieg", { rate: 200, nummer: 6, server: [2] }, ENDE],
  ["kommt in der höchsten Stufe ein Server dazu, wird sie noch einmal gefahren", { rate: 200, nummer: 6, server: [2, 3] }, 200],
  ["nach der siebten Stufe darf noch eine folgen", { rate: 180, nummer: 7, server: [2] }, 200],
  ["nach der achten Stufe endet der Anstieg, auch wenn gerade ein Server dazukam", { rate: 180, nummer: 8, server: [2, 3] }, ENDE],
]) {
  test(`Skalieren: ${fall}`, () => {
    assert.equal(naechsteStufe({ ...stufe, datenbankCpuProzent: 60, verloreneAnrufe: 0 }), erwartet);
  });
}
