import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { findPlan, istHoehererTarif } from "../../src/begriffe/plans.ts";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const VON_AUSSEN = Object.freeze({ "X-Forwarded-For": "203.0.113.9" });
const STARTER_PREIS_CENT = 799;
const PLUS_PREIS_CENT = 1499;
const BUSINESS_PREIS_CENT = 2499;
const STARTER_MINUTEN = 30;
const PLUS_MINUTEN = 60;
const BUSINESS_MINUTEN = 120;
const KATALOG = [
  { slug: "starter", amountCents: STARTER_PREIS_CENT, currency: "eur", includedMinutes: STARTER_MINUTEN },
  { slug: "plus", amountCents: PLUS_PREIS_CENT, currency: "eur", includedMinutes: PLUS_MINUTEN },
  { slug: "business", amountCents: BUSINESS_PREIS_CENT, currency: "eur", includedMinutes: BUSINESS_MINUTEN },
];

test("S3: findPlan(bekannt) -> Katalog-Objekt", () => {
  assert.equal(findPlan("starter")?.slug, "starter");
  assert.equal(findPlan("plus")?.slug, "plus");
  assert.equal(findPlan("business")?.slug, "business");
});

test("S3: findPlan(unbekannt/leer/undefined) -> null (Null-Zweig)", () => {
  assert.equal(findPlan("nope"), null);
  assert.equal(findPlan(""), null);
  assert.equal(findPlan(undefined), null);
});

for (const { ziel, laufend, erwartet } of [
  { ziel: "plus", laufend: "starter", erwartet: true },
  { ziel: "business", laufend: "starter", erwartet: true },
  { ziel: "business", laufend: "plus", erwartet: true },
  { ziel: "starter", laufend: "plus", erwartet: false },
  { ziel: "plus", laufend: "business", erwartet: false },
  { ziel: "plus", laufend: "plus", erwartet: false },
  { ziel: "business", laufend: null, erwartet: false },
  { ziel: "enterprise", laufend: "starter", erwartet: false },
]) {
  test(`Ist ${ziel} ein höherer Tarif als ${laufend ?? "kein Tarif"}? ${erwartet ? "ja" : "nein"}`, () => {
    assert.equal(istHoehererTarif(ziel, laufend), erwartet);
  });
}

describe("Katalog über HTTP", () => {
  let srv;
  before(async () => {
    srv = await starteHermesAufPglite({ env: { DASHBOARD_PASSWORD: "s3cret" } });
  });
  after(() => srv?.stop());

  async function assertKatalog(headers) {
    const res = await abrufMitFrist(`${srv.localUrl}/api/plans`, { headers });
    assert.equal(res.status, HTTP_OK);
    const plans = await res.json();
    assert.ok(Array.isArray(plans), "Antwort ist kein Array");
    assert.deepEqual(
      plans.map(({ slug, amountCents, currency, includedMinutes }) => ({ slug, amountCents, currency, includedMinutes })),
      KATALOG,
    );
  }

  test("GET /api/plans liefert den Spec-Katalog (oeffentlich, ohne Login)", () => assertKatalog({}));

  test("GET /api/plans liefert denselben Katalog auch von außen ohne Anmeldung", () => assertKatalog(VON_AUSSEN));
});
