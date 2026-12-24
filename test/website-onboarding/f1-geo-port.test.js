import { test } from "node:test";
import assert from "node:assert/strict";
import { normCountry, resolveOnboardCountry } from "../../src/kundenkonto/geo/resolve.ts";
import { DEFAULT_COUNTRY } from "../../src/begriffe/sprache-zeit.ts";

test("normCountry: striktes ISO-2 (gross), sonst null", () => {
  assert.equal(normCountry("fr"), "FR");
  assert.equal(normCountry(" gb "), "GB");
  assert.equal(normCountry("DEU"), null, "drei Buchstaben -> null");
  assert.equal(normCountry("F1"), null, "Ziffer -> null");
  assert.equal(normCountry(""), null);
  assert.equal(normCountry(null), null);
  assert.equal(normCountry(undefined), null);
});

test("resolveOnboardCountry: User-Wahl ist autoritativ (schlaegt IP-Vorschlag, R4)", () => {
  assert.equal(
    resolveOnboardCountry({ userCountry: "FR", proposedCountry: "DE", fallbackCountry: "DE" }),
    "FR",
    "Override gewinnt gegen gespoofte/abweichende IP",
  );
});

test("resolveOnboardCountry: ohne User-Wahl greift der IP-Vorschlag", () => {
  assert.equal(
    resolveOnboardCountry({ userCountry: null, proposedCountry: "FR", fallbackCountry: "DE" }),
    "FR",
  );
  assert.equal(
    resolveOnboardCountry({ userCountry: "", proposedCountry: "GB", fallbackCountry: "DE" }),
    "GB",
  );
});

test("resolveOnboardCountry: ohne User + ohne IP greift der config-Fallback", () => {
  assert.equal(
    resolveOnboardCountry({ userCountry: null, proposedCountry: null, fallbackCountry: "FR" }),
    "FR",
  );
});

test("resolveOnboardCountry: alles leer -> DEFAULT_COUNTRY (de-Welt: DE)", () => {
  assert.equal(
    resolveOnboardCountry({ userCountry: null, proposedCountry: null, fallbackCountry: "" }),
    DEFAULT_COUNTRY,
  );
  assert.equal(resolveOnboardCountry({}), DEFAULT_COUNTRY);
});

test("resolveOnboardCountry: ungueltige Eingaben fallen fail-safe durch (kein Schreiben von Muell)", () => {
  assert.equal(
    resolveOnboardCountry({ userCountry: "xx!", proposedCountry: "12", fallbackCountry: "FR" }),
    "FR",
  );
});

test("LAW-18 (Mechanismus, gruen) - Total-Ausfall der Geo-Ermittlung: Land = DEFAULT_COUNTRY", () => {
  assert.equal(resolveOnboardCountry({}), DEFAULT_COUNTRY);
});
