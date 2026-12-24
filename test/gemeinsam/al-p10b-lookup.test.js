import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import { LOOKUP_MAX_FACTS } from "../../src/elevenlabs/research/lookup-guard.ts";

const EXA_REQUEST_PRICE_CENTS = 0.7;
const EXA_PAGE_PRICE_CENTS = 0.1;

test("AL-P10c-3: die Suchgebuehr deckt die Exa-Preisliste fuer die tatsaechlich geholte Trefferzahl", () => {
  const needed = EXA_REQUEST_PRICE_CENTS + LOOKUP_MAX_FACTS * EXA_PAGE_PRICE_CENTS;
  assert.ok(
    config.research.lookupSearchFeeCents >= needed,
    `LOOKUP_SEARCH_FEE_CENTS=${config.research.lookupSearchFeeCents} deckt die Exa-Preisliste ` +
      `fuer LOOKUP_MAX_FACTS=${LOOKUP_MAX_FACTS} nicht (noetig: ${needed} Cent)`,
  );
});
