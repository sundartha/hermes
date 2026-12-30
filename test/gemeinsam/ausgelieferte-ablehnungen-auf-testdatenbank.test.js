import assert from "node:assert/strict";
import { test } from "node:test";

import { GERMAN_STOPWORDS } from "./deutsch-erkennung.mjs";

const ZEITGRENZE_MS = 180_000;
const HILFE = "ausgelieferte-ablehnungen.js";
const NEUE_FASSUNG = "gateRejectionTextsAufTestdatenbank";
const GATE_FAELLE = 10;

async function neueFassung() {
  const { gateRejectionTextsAufTestdatenbank } = await import("./ausgelieferte-ablehnungen.js");
  assert.equal(
    typeof gateRejectionTextsAufTestdatenbank,
    "function",
    `${HILFE} bietet ${NEUE_FASSUNG} an, die Hermes auf der Testdatenbank startet`,
  );
  return gateRejectionTextsAufTestdatenbank;
}

test(
  "Ablehnungen auf der Testdatenbank: 10 Gate-Faelle liefern je einen nicht leeren englischen Text",
  { timeout: ZEITGRENZE_MS },
  async () => {
    const gateRejectionTextsAufTestdatenbank = await neueFassung();
    const texte = await gateRejectionTextsAufTestdatenbank();
    assert.equal(texte.length, GATE_FAELLE, "je Fall genau ein Text");
    for (const text of texte) {
      assert.match(text, /\S/, "kein Ablehnungstext ist leer");
      assert.equal(GERMAN_STOPWORDS.test(text), false, `kein deutsches Wort im Ablehnungstext: ${text}`);
    }
  },
);
