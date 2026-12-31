import { test } from "node:test";
import assert from "node:assert/strict";

import { gesendeteAnfrage } from "../gemeinsam/gesendete-anfrage.mjs";
import { withFetch } from "../helpers.js";

process.env.TELNYX_API_BASE = "https://telnyx.test";
process.env.TELNYX_API_KEY = "KEYtest-laenderliste";

const { searchParamsForCountry } = await import("../../src/nummern/eingang.ts");
const { numberProvisioning } = await import("../../src/telephony/registry.ts");

const KUNDENLAENDER = ["US", "us", "DE", "FR", "fr", "XX", "", null, undefined];
const KANADISCHE_NUMMER = "+14165550123";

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

for (const land of ["CA", "ca"]) {
  test(`Nummernkauf fuer Kundenland ${land}: fragt Telnyx genau einmal nach kanadischen Ortsnummern`, async () => {
    const { urls } = await gesendeteAnfrage({ data: [] }, () =>
      numberProvisioning().searchNumbers(searchParamsForCountry(land)),
    );

    assert.equal(urls.length, 1, "genau eine Anfrage an Telnyx");
    const [url] = urls;
    assert.equal(url.origin + url.pathname, "https://telnyx.test/v2/available_phone_numbers");
    assert.equal(url.searchParams.get("filter[country_code]"), "CA");
    assert.equal(url.searchParams.get("filter[phone_number_type]"), "local", "Nummernart muss mitgeschickt werden");
  });
}

for (const land of ["GB", "gb"]) {
  test(`Nummernkauf fuer Kundenland ${land}: fragt Telnyx genau einmal nach landesweiten britischen Nummern`, async () => {
    const { urls } = await gesendeteAnfrage({ data: [] }, () =>
      numberProvisioning().searchNumbers(searchParamsForCountry(land)),
    );

    assert.equal(urls.length, 1, "genau eine Anfrage an Telnyx");
    const [url] = urls;
    assert.equal(url.origin + url.pathname, "https://telnyx.test/v2/available_phone_numbers");
    assert.equal(url.searchParams.get("filter[country_code]"), "GB");
    assert.equal(url.searchParams.get("filter[phone_number_type]"), "national", "die Freigabe gilt nur fuer landesweite Nummern");
  });
}

test("Nummernkauf fuer Kundenland CA: die angebotene Toronto-Nummer wird bei Telnyx bestellt", async () => {
  const angebot = { data: [{ phone_number: KANADISCHE_NUMMER }] };
  const { ergebnis: treffer, urls: suche } = await gesendeteAnfrage(angebot, () =>
    numberProvisioning().searchNumbers(searchParamsForCountry("CA")),
  );
  assert.equal(suche[0].searchParams.get("filter[country_code]"), "CA", "das Angebot kommt aus der Suche in Kanada");
  assert.deepEqual(treffer.map(({ e164 }) => e164), [KANADISCHE_NUMMER]);

  const anfragen = [];
  const telnyx = (adresse, init = {}) => {
    const url = new URL(adresse);
    anfragen.push(`${init.method ?? "GET"} ${url.pathname}`);
    const body =
      url.pathname === "/v2/number_orders"
        ? { data: { status: "success", phone_numbers: [{ phone_number: KANADISCHE_NUMMER }] } }
        : { data: [{ id: "num_ca_1", phone_number: KANADISCHE_NUMMER }] };
    return Promise.resolve({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
  };
  const gekauft = await withFetch(telnyx, () =>
    numberProvisioning().orderNumber({ e164: KANADISCHE_NUMMER, customerReference: "hermes-num_ca" }),
  );

  assert.deepEqual(gekauft, { e164: KANADISCHE_NUMMER, providerNumberId: "num_ca_1" });
  assert.equal(anfragen.filter((a) => a === "POST /v2/number_orders").length, 1, "genau eine Bestellung");
});

async function gesendeteBestellung(argumente) {
  const bestellungen = [];
  const telnyx = (adresse, init = {}) => {
    const url = new URL(adresse);
    if (url.pathname === "/v2/number_orders" && init.method === "POST") bestellungen.push(JSON.parse(init.body));
    const body =
      url.pathname === "/v2/number_orders"
        ? { data: { status: "success", phone_numbers: [{ phone_number: argumente.e164 }] } }
        : { data: [{ id: "num_ca_1", phone_number: argumente.e164 }] };
    return Promise.resolve({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
  };
  await withFetch(telnyx, () => numberProvisioning().orderNumber(argumente));
  assert.equal(bestellungen.length, 1, "genau eine Bestellung");
  return bestellungen[0];
}

test("Bestellung fuer ein Land mit Freigabe-Kennung: Telnyx bekommt die Kennung als requirement_group_id an der Nummer", async () => {
  const body = await gesendeteBestellung({ e164: KANADISCHE_NUMMER, customerReference: "hermes-num_x", freigabe: "rg_test_1" });

  assert.deepEqual(body.phone_numbers, [{ phone_number: KANADISCHE_NUMMER, requirement_group_id: "rg_test_1" }]);
});

test("Bestellung ohne Freigabe-Kennung: kein requirement_group_id, weder an der Nummer noch oben", async () => {
  const body = await gesendeteBestellung({ e164: KANADISCHE_NUMMER, customerReference: "hermes-num_x" });

  assert.deepEqual(body, { phone_numbers: [{ phone_number: KANADISCHE_NUMMER }], customer_reference: "hermes-num_x" });
});

for (const land of ["US", "CA"]) {
  test(`Suchauftrag fuer ${land}: die Laenderliste nennt keine Freigabe-Kennung, also traegt der Auftrag keine`, () => {
    assert.equal("freigabe" in searchParamsForCountry(land), false);
  });
}
