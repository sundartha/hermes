import { test } from "node:test";
import assert from "node:assert/strict";

import { config } from "../../src/config.ts";
import { CONSULT_POLL_HOLD_MS } from "../../src/consult/delivery.ts";

test("GQ-P2-5: die Offen-Frist traegt zwei volle Poll-Zyklen", () => {
  assert.ok(
    config.tenancy.consultOpenMs >= 2 * CONSULT_POLL_HOLD_MS,
    `consultOpenMs (${config.tenancy.consultOpenMs}) deckt zwei Long-Poll-Zyklen von je ${CONSULT_POLL_HOLD_MS} ms nicht ab`,
  );
});
