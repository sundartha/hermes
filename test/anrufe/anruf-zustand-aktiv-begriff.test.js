import assert from "node:assert/strict";
import { test } from "node:test";

import * as zustand from "../../src/begriffe/anruf-zustand.ts";

test("anruf-zustand-aktiv-begriff: der Begriff nennt den laufenden Anruf active", () => {
  assert.equal(zustand.ANRUF_AKTIV, "active");
  assert.equal(zustand.anrufZustandVon(zustand.ANRUF_AKTIV), "active");
});

test("anruf-zustand-aktiv-begriff: ein Anruf kennt genau diese vier Zustaende", () => {
  assert.deepEqual([...zustand.ANRUF_ZUSTAENDE], ["active", "completed", "failed", "cancelled"]);
});
