import { test } from "node:test";
import assert from "node:assert/strict";

import { gesendeteAnfrage } from "../gemeinsam/gesendete-anfrage.mjs";

process.env.TELNYX_API_BASE = "https://telnyx.test";
process.env.TELNYX_API_KEY = "KEYtest-laenderliste";

const { searchParamsForCountry } = await import("../../src/nummern/eingang.ts");
const { numberProvisioning } = await import("../../src/telephony/registry.ts");

const KUNDENLAENDER = ["US", "us", "DE", "FR", "CA", "", null, undefined];

for (const land of KUNDENLAENDER) {
  test(`Nummernkauf fuer Kundenland ${JSON.stringify(land) ?? "(fehlt)"}: fragt Telnyx genau einmal nach US-Ortsnummern`, async () => {
    const { urls } = await gesendeteAnfrage({ data: [] }, () =>
      numberProvisioning().searchNumbers(searchParamsForCountry(land)),
    );

    assert.equal(urls.length, 1, "genau eine Anfrage an Telnyx");
    const [url] = urls;
    assert.equal(url.origin + url.pathname, "https://telnyx.test/v2/available_phone_numbers");
    assert.equal(url.searchParams.get("filter[country_code]"), "US");
    assert.equal(url.searchParams.get("filter[phone_number_type]"), "local", "Nummernart muss mitgeschickt werden");
  });
}
