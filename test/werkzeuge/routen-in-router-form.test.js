import assert from "node:assert/strict";
import { test } from "node:test";

import { regelMeldungen } from "../helpers/eslint-regel.js";

const meldungen = regelMeldungen("no-restricted-syntax");

for (const datei of [
  "src/anrufe/routen/api-read.ts",
  "src/betrieb/routen/intern-status.ts",
  "src/billing/routen/api-billing.ts",
  "src/kundenkonto/routen/api-onboard.ts",
  "src/mcp/routen/mcp.ts",
  "src/posteingang/routen/api-inbox.ts",
])
  test(`Lint lehnt einen einzeln exportierten Handler in ${datei} ab: eine Route steht in Router-Form`, async () => {
    const gefunden = (await meldungen(datei, "export function statusHandler() {}\n")).map(({ message }) => message);
    assert.equal(gefunden.length, 1, `genau eine Meldung, bekam: ${JSON.stringify(gefunden)}`);
    assert.match(gefunden[0], /^Eine Route steht in Router-Form/);
  });
