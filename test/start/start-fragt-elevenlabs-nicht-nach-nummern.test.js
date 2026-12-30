import assert from "node:assert/strict";
import { test } from "node:test";

import { LISTE_ABFRAGEN, starteNummernkonto } from "../gemeinsam/el-nummernkonto.js";
import { LAUF_NUMMERNPRUEFUNG, REPARATUR_AN, eintrag, nummer } from "../gemeinsam/start-abgleich.js";
import { UHR_STEHT_AB_DEM_START } from "../gemeinsam/uhr-steht-ab-dem-start.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });

test("Startet ein Server mit aktiven, registrierten Nummern, fragt er ElevenLabs nach keiner Nummer; das macht erst die stündliche Prüfung", ZEITGRENZE, async (t) => {
  const { anfragen, umgebung } = await starteNummernkonto(t, { liste: [eintrag(1), eintrag(2)] });
  const srv = await starteHermesAufTestdatenbank({
    env: { ...umgebung, ...REPARATUR_AN, ...UHR_STEHT_AB_DEM_START },
    seed: seedState({ numbers: [nummer(1), nummer(2)] }),
  });
  t.after(() => srv.stop());
  await srv.hintergrund.abwarten();
  assert.deepEqual(anfragen, [], "der Start fragt bei ElevenLabs keine Nummern ab");

  await srv.hintergrund.starte(LAUF_NUMMERNPRUEFUNG);
  assert.deepEqual(anfragen, [LISTE_ABFRAGEN], "die Prüfung fragt die Nummernliste genau einmal ab");
});
