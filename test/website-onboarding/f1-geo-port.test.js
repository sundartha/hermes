import { test } from "node:test";
import assert from "node:assert/strict";
import { makeStubGeoLookup, nullGeoLookup } from "../../src/geo/stub.ts";
import { makeMaxmindGeoLookup } from "../../src/geo/maxmind.ts";
import { normCountry, resolveOnboardCountry } from "../../src/geo/resolve.ts";
import { DEFAULT_COUNTRY } from "../../src/begriffe/sprache-zeit.ts";

test("makeStubGeoLookup: bekannte IP -> {country}; unbekannte -> null", () => {
  const lookup = makeStubGeoLookup({ "1.2.3.4": "FR", "9.9.9.9": "GB" });
  assert.deepEqual(lookup("1.2.3.4"), { country: "FR" });
  assert.deepEqual(lookup("9.9.9.9"), { country: "GB" });
  assert.equal(lookup("0.0.0.0"), null, "unbekannte IP -> null");
  assert.equal(lookup(undefined), null, "fehlende IP -> null");
});

test("makeStubGeoLookup: ohne Tabelle loest nichts auf (null)", () => {
  const lookup = makeStubGeoLookup();
  assert.equal(lookup("1.2.3.4"), null);
});

test("nullGeoLookup: loest NIE auf -> immer null (DE-Fallback beim Aufrufer)", () => {
  assert.equal(nullGeoLookup("1.2.3.4"), null);
  assert.equal(nullGeoLookup(""), null);
});

test("makeMaxmindGeoLookup: ohne Reader/Asset fail-safe null (kein Crash, kein Dep)", () => {
  const withPath = makeMaxmindGeoLookup("/nonexistent/GeoLite2-Country.mmdb");
  const noPath = makeMaxmindGeoLookup("");
  assert.equal(withPath("1.2.3.4"), null);
  assert.equal(noPath("1.2.3.4"), null);
  assert.equal(makeMaxmindGeoLookup()("1.2.3.4"), null, "ohne dbPath-Arg ebenfalls null");
});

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
