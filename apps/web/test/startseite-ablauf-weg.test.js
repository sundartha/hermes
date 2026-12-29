import assert from "node:assert/strict";
import { test } from "node:test";
import { reiseDesZettels } from "../src/lib/startseite/ablauf-weg.js";

test("Der Zettel ist nach drei Vierteln seines Wegs bei Hermes, wenn der Weg vom Chat zu ihm dreimal so lang ist wie der zur Taverne", () => {
  assert.deepEqual(reiseDesZettels("M0 0C0 10 0 20 0 30", "C0 33 0 36 0 40"), { weg: "M0 0C0 10 0 20 0 30C0 33 0 36 0 40", beiHermes: "75.00%" });
});
