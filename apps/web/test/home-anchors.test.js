import { test } from "node:test";
import assert from "node:assert/strict";
import { homeHref } from "../src/lib/home-anchors.js";

test("homeHref: bekannter Anker -> /#anker, ein unbekannter bricht den Build ab", () => {
  assert.equal(homeHref("so-funktionierts"), "/#loslegen");
  assert.equal(homeHref("preise"), "/#preise");
  assert.throws(() => homeHref("pricing"), /Unbekannter Startseiten-Anker/);
});
