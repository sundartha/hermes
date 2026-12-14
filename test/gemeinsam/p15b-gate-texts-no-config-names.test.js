import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import * as ausgehendeSperren from "../../src/telephony/outbound-gates.ts";

const CONFIG_IDENTIFIER = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/;
const ARG_PLACEHOLDER = "<arg>";

function materializeGateTexts(sperrtexte) {
  const out = [];
  for (const [key, value] of Object.entries(sperrtexte))
    out.push({
      label: key,
      text:
        typeof value === "function"
          ? value(...Array.from({ length: value.length }, () => ARG_PLACEHOLDER))
          : value,
    });
  return out;
}

test("P15b/C3: kein Ablehnungstext nennt einen internen Konfigurations-Bezeichner", () => {
  const sperrtexte = ausgehendeSperren.SPERRTEXTE;
  assert.ok(sperrtexte, "die englischen Sperrtexte stehen als SPERRTEXTE in outbound-gates.ts");
  const texts = materializeGateTexts(sperrtexte);
  assert.equal(texts.length, Object.keys(sperrtexte).length, "jeder Schluessel wurde geprueft");
  assert.ok(texts.length > 0);
  const hits = texts.filter((t) => CONFIG_IDENTIFIER.test(t.text));
  assert.deepEqual(
    hits.map((h) => `${h.label}: ${h.text.match(CONFIG_IDENTIFIER)[0]}`),
    [],
    "ein Ablehnungstext nennt NIE einen internen Env-/Konfigurationsnamen",
  );
});

test("P15b/C3: das Waechter-Muster trifft legitime Kuerzel NICHT (Kalibrierung)", () => {
  for (const ok of ["KYC", "SMS", "EUR", "E.164", "NaN", "Hermes", "Anruf verweigert."])
    assert.equal(CONFIG_IDENTIFIER.test(ok), false, `${ok} ist kein Konfigurations-Bezeichner`);
  for (const bad of ["ALLOWED_COUNTRY_CODES", "MAX_BUDGET_EUR", "OUTBOUND_FROZEN"])
    assert.equal(CONFIG_IDENTIFIER.test(bad), true, `${bad} muss anschlagen`);
});

test("Sperrtexte stehen nur an einem Ort: src/i18n/gate-texts.ts gibt es nicht mehr", () => {
  assert.equal(
    existsSync(new URL("../../src/i18n/gate-texts.ts", import.meta.url)),
    false,
    "die Gate-Tabelle mit de/en/fr ist geloescht, die englischen Texte stehen in SPERRTEXTE",
  );
});
