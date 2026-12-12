import assert from "node:assert/strict";
import { test } from "node:test";

import { beschreibeSitzungen } from "./wartende-auf-ablage.js";

test("WARTENDE-LESUNGEN: die Beschreibung nennt pid, state, wait_event_type und 80 Zeichen der Abfrage", () => {
  const text = beschreibeSitzungen([{ pid: 12, state: "active", wait_event_type: "Lock", query: "x".repeat(200) }]);
  assert.equal(text, `pid=12 state=active wait_event_type=Lock query=${"x".repeat(80)}`);
});
