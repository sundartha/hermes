import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { findPlan } from "../../src/begriffe/plans.ts";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const VON_AUSSEN = Object.freeze({ "X-Forwarded-For": "203.0.113.9" });
const STARTER_PREIS_CENT = 499;
const BUSINESS_PREIS_CENT = 999;
const KATALOG = [
  { slug: "starter", amountCents: STARTER_PREIS_CENT, currency: "eur" },
  { slug: "business", amountCents: BUSINESS_PREIS_CENT, currency: "eur" },
];

test("S3: findPlan(bekannt) -> Katalog-Objekt", () => {
  assert.equal(findPlan("starter")?.slug, "starter");
  assert.equal(findPlan("business")?.slug, "business");
});

test("S3: findPlan(unbekannt/leer/undefined) -> null (Null-Zweig)", () => {
  assert.equal(findPlan("nope"), null);
  assert.equal(findPlan(""), null);
  assert.equal(findPlan(undefined), null);
});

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
      plans.map(({ slug, amountCents, currency }) => ({ slug, amountCents, currency })),
      KATALOG,
    );
  }

  test("GET /api/plans liefert den Spec-Katalog (oeffentlich, ohne Login)", () => assertKatalog({}));

  test("GET /api/plans liefert denselben Katalog auch von außen ohne Anmeldung", () => assertKatalog(VON_AUSSEN));
});
