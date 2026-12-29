import assert from "node:assert/strict";
import test from "node:test";

import * as ansturm from "../../scripts/last/ansturm.mjs";
import { kaufeAmErsatz } from "./ersatz-kauf-melden.js";

const ZEITGRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const HTTP_ZU_VIELE = 429;

for (const [fall, hermesAntwortet, abgewiesen] of [
  ["nimmt Hermes die Meldung im dritten Versuch an, sind es 2", [HTTP_ZU_VIELE, HTTP_ZU_VIELE, HTTP_OK], 2],
  ["gibt Stripe nach dem fünften Versuch auf, sind es 5", [HTTP_ZU_VIELE, HTTP_ZU_VIELE, HTTP_ZU_VIELE, HTTP_ZU_VIELE, HTTP_ZU_VIELE], 5],
]) {
  test(`Endet die Last direkt nach dem Bezahlen, zählt der Ansturm auch die Stripe-Meldungen, die Hermes erst danach abweist: ${fall}`, ZEITGRENZE, async (t) => {
    const { ersatz } = await kaufeAmErsatz(t, hermesAntwortet);
    assert.equal(await ansturm.zaehleAbgewieseneStripeMeldungen({ ersatz: ersatz.url, signal: t.signal }), abgewiesen);
  });
}
