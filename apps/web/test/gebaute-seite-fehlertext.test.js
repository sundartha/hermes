import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSite } from "./gebaute-seite.js";

test("Fehlgeschlagener Astro-Build nennt die Ausgabe des Builds in der Fehlermeldung", () => {
  const fehlendeKonfiguration = "gibt-es-nicht-fuer-fehlertext.config.mjs";
  assert.throws(
    () => buildSite("fehlertext-", "dist", { extraArgs: ["--config", fehlendeKonfiguration] }),
    (fehler) => {
      assert.match(fehler.message, /Astro build failed/);
      assert.match(fehler.message, /Details:\n/);
      assert.ok(fehler.message.includes(fehlendeKonfiguration));
      return true;
    },
  );
});
