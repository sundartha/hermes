import assert from "node:assert/strict";

import * as anrufe from "../../src/anrufe/eingang.ts";

export function neueAbrechnungsverfolgung() {
  assert.equal(
    typeof anrufe.erzeugeAbrechnungsverfolgung,
    "function",
    "src/anrufe/eingang.ts reicht erzeugeAbrechnungsverfolgung weiter, damit Tests terminateAndBillCall und warteAufOffeneAbrechnungen wie im Start von einer erzeugten Verfolgung holen",
  );
  return anrufe.erzeugeAbrechnungsverfolgung();
}

export const mitAbrechnungsverfolgung = (abhaengigkeiten) => ({
  ...abhaengigkeiten,
  abrechnungsverfolgung: neueAbrechnungsverfolgung(),
});
