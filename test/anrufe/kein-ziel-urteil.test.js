import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ausgehendAusgewertet } from "./ergebnis-ueber-werkzeuge.js";
import { starteWelt } from "./welt-nach-auflegen.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const GESPRAECH = [
  { role: "agent", message: "Passt Ihnen Dienstag um 10 Uhr?" },
  { role: "user", message: "Ja, das passt." },
];

let welt;

before(async () => {
  welt = await starteWelt();
}, START);

after(() => welt?.stop());

async function lies(pfad) {
  const antwort = await abrufMitFrist(`${welt.srv.localUrl}${pfad}`);
  assert.equal(antwort.status, HTTP_OK, pfad);
  return antwort.json();
}

const ausListe = (pfad) => async (id) => (await lies(pfad)).calls.find((anruf) => anruf.id === id);

const ANSICHTEN = {
  "/api/state": ausListe("/api/state"),
  "der Datenexport": ausListe("/api/tenant-data/export"),
  "/api/calls/:id": (id) => lies(`/api/calls/${id}`),
};

async function keineAnsichtNenntEinZiel(id) {
  for (const [name, leseAnruf] of Object.entries(ANSICHTEN)) {
    const anruf = await leseAnruf(id);
    assert.equal(anruf?.summary, "Kurz.", `Vorbedingung: ${name} enthält den ausgewerteten Anruf`);
    assert.equal("objectiveAchieved" in anruf, false, `${name} nennt weiter ein Urteil, ob das Ziel erreicht ist`);
  }
}

for (const { fall, id, ziel } of [
  { fall: "erreicht", id: "call_ziel_ja", ziel: true },
  { fall: "nicht erreicht", id: "call_ziel_nein", ziel: false },
  { fall: "unklar", id: "call_ziel_unklar", ziel: "unclear" },
  { fall: "nichts dazu", id: "call_ziel_fehlt", ziel: undefined },
])
  test(`Hermes speichert und zeigt nicht, ob das Ziel erreicht ist, das beurteilt der Assistent des Kunden (Modell sagt: ${fall})`, GRENZE, async (t) => {
    await ausgehendAusgewertet(t, welt, { id, zeilen: GESPRAECH, modell: { reached: "person", objective_achieved: ziel } });
    const { rows } = await welt.srv.sql("SELECT summary, objective_achieved FROM call WHERE id = $1", [id]);
    assert.deepEqual(rows, [{ summary: "Kurz.", objective_achieved: null }]);
    await keineAnsichtNenntEinZiel(id);
  });

test("auch bei einem alten Anruf mit gespeichertem Ziel zeigt keine Ansicht dieses Urteil", GRENZE, async (t) => {
  const id = "call_ziel_alt";
  await ausgehendAusgewertet(t, welt, { id, zeilen: GESPRAECH, modell: { reached: "person" } });
  await welt.srv.sql("UPDATE call SET objective_achieved = 'true' WHERE id = $1", [id]);
  await keineAnsichtNenntEinZiel(id);
});
