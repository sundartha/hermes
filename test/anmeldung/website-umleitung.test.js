import assert from "node:assert/strict";
import { test } from "node:test";

import { websiteUmleitung } from "../../src/website-umleitung.ts";

const PRODUKTION = "https://app.sundartha.com";

for (const [adresse, ziel] of [
  ["/", "https://sundartha.com/"],
  ["/de", "https://sundartha.com/de/"],
  ["/de/", "https://sundartha.com/de/"],
  ["/impressum", "https://sundartha.com/impressum/"],
  ["/impressum/", "https://sundartha.com/impressum/"],
  ["/legal/imprint", "https://sundartha.com/legal/imprint/"],
  ["/legal/imprint/", "https://sundartha.com/legal/imprint/"],
  ["/?utm_source=linkedin&utm_medium=social", "https://sundartha.com/?utm_source=linkedin&utm_medium=social"],
  ["/impressum?a=1", "https://sundartha.com/impressum/?a=1"],
  ["/?ziel=https://boese.example", "https://sundartha.com/?ziel=https://boese.example"],
]) {
  test(`Wer in der Produktion ${adresse} öffnet, landet auf ${ziel}`, () => {
    assert.equal(websiteUmleitung({ publicUrl: PRODUKTION, adresse }), ziel);
  });
}

for (const adresse of [
  "/agb/",
  "/datenschutz/",
  "/legal/terms/",
  "/legal/privacy/",
  "/kuendigen/",
  "/widerruf/",
  "/app",
  "/app/bezahlen/",
  "/healthz",
  "/auth/login",
  "/mcp",
  "/.well-known/oauth-protected-resource",
  "/constructor",
  "//boese.example/",
]) {
  test(`In der Produktion leitet ${adresse} nicht auf sundartha.com`, () => {
    assert.equal(websiteUmleitung({ publicUrl: PRODUKTION, adresse }), null);
  });
}

for (const [umgebung, publicUrl] of [
  ["Staging", "https://hermes-staging-erpv.onrender.com"],
  ["ein lokaler Server", "http://localhost:3000"],
  ["ein Server ohne PUBLIC_URL", ""],
]) {
  for (const adresse of ["/", "/impressum/"]) {
    test(`${umgebung} leitet ${adresse} nicht auf sundartha.com`, () => {
      assert.equal(websiteUmleitung({ publicUrl, adresse }), null);
    });
  }
}
