import assert from "node:assert/strict";
import { test } from "node:test";

import { GERMAN_STOPWORDS } from "./deutsch-erkennung.mjs";
import { probeZaehltAlsJsonNutzer } from "../helpers/json-nutzung-probe.js";

const ZEITGRENZE_MS = 180_000;
const HILFE = "ausgelieferte-ablehnungen.js";
const NEUE_FASSUNG = "gateRejectionTextsAufPglite";
const FAELLE_OHNE_UNLESBAREN_VERBRAUCH = 12;

async function neueFassung() {
  const { gateRejectionTextsAufPglite } = await import("./ausgelieferte-ablehnungen.js");
  assert.equal(
    typeof gateRejectionTextsAufPglite,
    "function",
    `${HILFE} bietet ${NEUE_FASSUNG} an, die Hermes auf pglite startet`,
  );
  return gateRejectionTextsAufPglite;
}

test(
  "Ablehnungen auf pglite: 12 Gate-Faelle ohne den unlesbaren Verbrauch liefern je einen nicht leeren englischen Text",
  { timeout: ZEITGRENZE_MS },
  async () => {
    const gateRejectionTextsAufPglite = await neueFassung();
    const texte = await gateRejectionTextsAufPglite();
    assert.equal(texte.length, FAELLE_OHNE_UNLESBAREN_VERBRAUCH, "je Fall genau ein Text");
    for (const text of texte) {
      assert.match(text, /\S/, "kein Ablehnungstext ist leer");
      assert.equal(GERMAN_STOPWORDS.test(text), false, `kein deutsches Wort im Ablehnungstext: ${text}`);
    }
  },
);

test("Ablehnungs-Hilfe: die Fassung auf pglite zaehlt fuer die JSON-Ratsche nicht als Nutzung, die alte weiter", async () => {
  await neueFassung();
  assert.equal(probeZaehltAlsJsonNutzer(HILFE, [NEUE_FASSUNG]), false, "nur die neue Fassung: kein JSON-Nutzer");
  assert.equal(probeZaehltAlsJsonNutzer(HILFE, ["gateRejectionTexts"]), true, "gateRejectionTexts zaehlt weiter");
  assert.equal(probeZaehltAlsJsonNutzer(HILFE, ["mcpErrorTexts"]), false, "mcpErrorTexts bleibt JSON-frei");
});
