import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { umzugsziel } from "../src/lib/umzugsziel.js";

const WEBSITE = "https://sundartha.com";
const GATEWAY = "https://app.sundartha.com";
const LOCAL = "http://127.0.0.1:4321";
const ORIGINS = Object.freeze({ website: WEBSITE, gateway: GATEWAY });

function assertLeadsTo(address, expected, origins = ORIGINS) {
  const target = umzugsziel(address, origins);
  assert.equal(target && new URL(target, address).href, expected, `${address} führt an die falsche Stelle`);
}

describe("Wohin eine Adresse des Kundenbereichs führt", () => {
  test("Von sundartha.com geht es auf dieselbe Adresse am Gateway, mit Pfad, Abfrage und Anker", () => {
    for (const rest of ["/app", "/app/", "/app#kuendigen", "/app/bezahlen?tarif=starter", "/app/bezahlen#kundenportal", "/app/nummer?sub=pending&tarif=business#oben"]) {
      assertLeadsTo(`${WEBSITE}${rest}`, `${GATEWAY}${rest}`);
    }
  });

  test("Alle anderen Adressen bleiben, wo sie sind: Sonst verliert /app den Wunsch zu kündigen, oder eine Seite lädt sich endlos neu", () => {
    for (const origin of [GATEWAY, LOCAL, "https://sundartha.com.example", "https://test.sundartha.com"]) {
      for (const rest of [
        "/app", "/app/", "/app#kuendigen", "/app/#kuendigen", "/app#abrechnung", "/app#kundenportal", "/app/#kundenportal", "/app?x=kuendigen", "/app#verbinden", "/app#toString",
        "/app/bezahlen", "/app/bezahlen?tarif=starter",
        "/app/nummer?sub=pending", "/app/nummer#kuendigen",
      ]) {
        assertLeadsTo(`${origin}${rest}`, null);
      }
    }
  });

  test("Liegen Website und Gateway auf derselben Adresse, gibt es keinen Wechsel", () => {
    const same = { website: WEBSITE, gateway: WEBSITE };
    assertLeadsTo(`${WEBSITE}/app/bezahlen?tarif=starter`, null, same);
    assertLeadsTo(`${WEBSITE}/app#kuendigen`, null, same);
  });
});
