import assert from "node:assert/strict";
import { test } from "node:test";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const HELFER = new URL("../pg-helpers.js", import.meta.url).href;
const QUELLE = new URL("../../src/store/eingang.js", import.meta.url).href;
const ZEITGRENZE_MS = 120_000;
const KIND = `import { testdatenbankAlsRolleOhneSuperuser, makePgStoreMitSperre } from ${JSON.stringify(HELFER)};
import { speicherBereiche } from ${JSON.stringify(QUELLE)};
const db = await testdatenbankAlsRolleOhneSuperuser();
const speicher = makePgStoreMitSperre({ withClient: (fn) => fn(db) });
await speicher.init();
const { ausfall } = speicherBereiche(speicher);
const code = "not-placed:endlosschleife";
const nowMs = Date.parse("2026-09-01T10:00:00.000Z");
await ausfall.notizClaimen({ code, nowMs });
const marker = await ausfall.offenerMarker({ code });
process.stdout.write(JSON.stringify({ code: marker.code, geschlossen: marker.closedAt }));
process.exit(0);`;

test("ausfall-endlosschleife: das Anlegen eines Markers endet und liefert die offene Zeile", { timeout: ZEITGRENZE_MS }, async () => {
  const lauf = await skriptLauf("Anlegen eines Markers", [process.execPath, "--input-type=module", "-e", KIND]);

  assert.equal(lauf.status, 0, lauf.stderr);
  assert.deepEqual(JSON.parse(lauf.stdout), {
    code: "not-placed:endlosschleife",
    geschlossen: null,
  });
});
