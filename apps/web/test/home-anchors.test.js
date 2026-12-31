import { test } from "node:test";
import assert from "node:assert/strict";
import { currentAnchor, homeHref } from "../src/lib/home-anchors.js";

test("homeHref: bekannter Anker -> /#anker, ein unbekannter bricht den Build ab", () => {
  assert.equal(homeHref("so-funktionierts"), "/#loslegen");
  assert.equal(homeHref("preise"), "/#preise");
  assert.throws(() => homeHref("pricing"), /Unbekannter Startseiten-Anker/);
});

for (const [hash, section] of [
  ["#so-funktionierts", "loslegen"],
  ["#idea", "loslegen"],
  ["#uses", "loslegen"],
  ["#setup", "loslegen"],
  ["#chatgpt", "loslegen"],
  ["#pricing", "preise"],
  ["", null],
  ["#gibt-es-nicht", null],
  ["#preise", null],
]) {
  test(`Ein alter Link auf „/${hash}“ führt ${section ? `zum Abschnitt „${section}“` : "zu keinem anderen Abschnitt"}`, () => {
    assert.equal(currentAnchor(hash), section);
  });
}
