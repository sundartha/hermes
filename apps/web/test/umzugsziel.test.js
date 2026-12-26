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

describe("Wohin eine alte Adresse des Kundenbereichs führt", () => {
  test("Alte Anker des Kundenbereichs führen in die Bezahlansicht, mit und ohne Schrägstrich am Ende", () => {
    for (const origin of [GATEWAY, LOCAL]) {
      for (const path of ["/app", "/app/", "/neu/app", "/neu/app/"]) {
        assertLeadsTo(`${origin}${path}#kuendigen`, `${origin}/app/bezahlen#kuendigen`);
        assertLeadsTo(`${origin}${path}#abrechnung`, `${origin}/app/bezahlen#kundenportal`);
        assertLeadsTo(`${origin}${path}#kundenportal`, `${origin}/app/bezahlen#kundenportal`);
      }
    }
  });

  test("Von sundartha.com geht es auf dieselbe Adresse am Gateway, mit Pfad, Abfrage und Anker", () => {
    for (const rest of ["/app", "/app/", "/app#kuendigen", "/app/bezahlen?tarif=starter", "/app/bezahlen#kundenportal", "/app/nummer?sub=pending&tarif=business#oben"]) {
      assertLeadsTo(`${WEBSITE}${rest}`, `${GATEWAY}${rest}`);
    }
  });

  test("Alle anderen Adressen bleiben, wo sie sind: Sonst lädt sich die Bezahlansicht endlos selbst neu", () => {
    for (const origin of [GATEWAY, LOCAL, "https://sundartha.com.example", "https://test.sundartha.com"]) {
      for (const rest of [
        "/app", "/app/", "/app?x=kuendigen", "/app#verbinden", "/app#toString",
        "/app/bezahlen", "/app/bezahlen#kuendigen", "/app/bezahlen/#kuendigen", "/app/bezahlen#kundenportal", "/app/bezahlen/#kundenportal",
        "/app/nummer?sub=pending", "/app/nummer#kuendigen",
      ]) {
        assertLeadsTo(`${origin}${rest}`, null);
      }
    }
  });

  test("Liegen Website und Gateway auf derselben Adresse, gibt es keinen Wechsel, die alten Anker gehen trotzdem", () => {
    const same = { website: WEBSITE, gateway: WEBSITE };
    assertLeadsTo(`${WEBSITE}/app/bezahlen?tarif=starter`, null, same);
    assertLeadsTo(`${WEBSITE}/app#kuendigen`, `${WEBSITE}/app/bezahlen#kuendigen`, same);
  });
});
