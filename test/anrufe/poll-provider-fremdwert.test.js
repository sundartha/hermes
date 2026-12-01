import assert from "node:assert/strict";
import { test } from "node:test";

import { pollProviderErrorReason } from "../../src/telephony/failure-reason.ts";

const TABELLE = [
  [404, "result-unknown:poll-provider-404"],
  ["503", "result-unknown:poll-provider-503"],
  [[404], "result-unknown:poll-provider"],
  [{}, "result-unknown:poll-provider"],
  [true, "result-unknown:poll-provider"],
  [null, "result-unknown:poll-provider"],
  [undefined, "result-unknown:poll-provider"],
];

for (const [eingabe, erwartet] of TABELLE) {
  test(`pollProviderErrorReason(${JSON.stringify(eingabe)}) ergibt ${erwartet}`, () => {
    assert.equal(pollProviderErrorReason(eingabe), erwartet);
  });
}
