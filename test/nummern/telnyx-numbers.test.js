import { test } from "node:test";
import assert from "node:assert/strict";

const API_BASE = "https://telnyx.test";
const API_KEY = "KEYtest-secret-do-not-leak";
process.env.TELNYX_API_BASE = API_BASE;
process.env.TELNYX_API_KEY = API_KEY;

const { telnyxNumberProvisioning: prov } =
  await import("../../src/telephony/adapters/telnyx/numbers.js");
const { numberProvisioning } = await import("../../src/telephony/registry.ts");
const { PROVIDER } = await import("../../src/begriffe/nummern-vergabe.ts");
const { CENTS_PER_EUR, MICRO_CENTS_PER_CENT } = await import("../../src/begriffe/abrechnung.ts");
const { config } = await import("../../src/config.ts");

function stubFetch(response) {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || "GET", headers: opts.headers || {}, body: opts.body });
    const r = typeof response === "function" ? response(url, opts) : response;
    return {
      ok: r.ok ?? true,
      status: r.status ?? 200,
      json: async () => r.json ?? {},
      text: async () => r.text ?? JSON.stringify(r.json ?? {}),
    };
  };
  return calls;
}

test("searchNumbers: GET available_phone_numbers mit country/voice-Filter -> e164-Liste", async () => {
  const calls = stubFetch({
    json: { data: [{ phone_number: "+12025550101" }, { phone_number: "+12025550102" }] },
  });
  const res = await prov.searchNumbers({ countryCode: "US", limit: 2 });
  assert.deepEqual(res, [{ e164: "+12025550101" }, { e164: "+12025550102" }]);
  assert.equal(calls[0].method, "GET");
  assert.ok(calls[0].url.startsWith(`${API_BASE}/v2/available_phone_numbers?`));
  assert.match(decodeURIComponent(calls[0].url), /filter\[country_code\]=US/);
  assert.match(decodeURIComponent(calls[0].url), /filter\[features\]\[\]=voice/);
  assert.equal(calls[0].headers.Authorization, `Bearer ${API_KEY}`);
});

const MICRO_CENTS_PER_CURRENCY_UNIT = CENTS_PER_EUR * MICRO_CENTS_PER_CENT;

test("searchNumbers uebernimmt cost_information als geparsten Preis (GANZZAHL Mikro-Cent)", async () => {
  stubFetch({
    json: {
      data: [
        {
          phone_number: "+12025550101",
          cost_information: { upfront_cost: "1.00", monthly_cost: "0.50", currency: "usd" },
        },
      ],
    },
  });
  const res = await prov.searchNumbers({ countryCode: "US" });
  assert.deepEqual(res, [
    {
      e164: "+12025550101",
      price: {
        upfrontMicroCents: MICRO_CENTS_PER_CURRENCY_UNIT,
        monthlyMicroCents: MICRO_CENTS_PER_CURRENCY_UNIT / 2,
        currency: "USD",
      },
    },
  ]);
});

test("searchNumbers ohne cost_information -> Bestandsform { e164 } (kein null-Feld)", async () => {
  stubFetch({
    json: {
      data: [
        { phone_number: "+12025550101", cost_information: null },
        {
          phone_number: "+12025550102",
          cost_information: { upfront_cost: "1.00", monthly_cost: "1.00", currency: "USD" },
        },
      ],
    },
  });
  const res = await prov.searchNumbers({ countryCode: "US" });
  assert.deepEqual(res[0], { e164: "+12025550101" }, "kein price-Feld, kein price:null");
  assert.ok(res[1].price, "der Treffer MIT Preis bleibt davon unberuehrt");
});

test("searchNumbers verwirft einen unvollstaendigen/unparsbaren Preis ganz (nie Teil-Preis)", async () => {
  const unvollstaendig = [
    { upfront_cost: "1.00", monthly_cost: "0.50" },
    { upfront_cost: "1.00", currency: "USD" },
    { upfront_cost: "gratis", monthly_cost: "0.50", currency: "USD" },
    { upfront_cost: "-1.00", monthly_cost: "0.50", currency: "USD" },
  ];
  for (const cost_information of unvollstaendig) {
    stubFetch({ json: { data: [{ phone_number: "+12025550101", cost_information }] } });
    const res = await prov.searchNumbers({ countryCode: "US" });
    assert.deepEqual(res, [{ e164: "+12025550101" }], `Teil-Preis ${JSON.stringify(cost_information)}`);
  }
});

const BESTELLUNG = { status: "success", customer_reference: "hermes-num_x", phone_numbers: [{ id: "ord_sub_1", phone_number: "+12025550101" }] };
const orderResponder = (url, opts = {}) => {
  if (url.includes("/v2/number_orders") && opts.method === "POST") return { json: { data: BESTELLUNG } };
  if (url.includes("/v2/number_orders")) return { json: { data: [BESTELLUNG] } };
  return { json: { data: [{ id: "num_abc", phone_number: "+12025550101" }] } };
};

test("orderNumber: connection_id und customer_reference im Order-Body, kein Idempotency-Key -> {e164, providerNumberId via resolve}", async () => {
  const calls = stubFetch(orderResponder);
  const res = await prov
    .orderNumber({ e164: "+12025550101", connectionId: "conn_1", customerReference: "hermes-num_x" })
    .catch((fehler) => ({ fehler: fehler.message }));
  assert.deepEqual(res, { e164: "+12025550101", providerNumberId: "num_abc" }, "eine Bestellung mit Kundenreferenz liefert Nummer und Nummern-ID");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, `${API_BASE}/v2/number_orders`);
  assert.equal(calls[0].headers["Idempotency-Key"], undefined, "die Bestellung trägt keinen Idempotency-Key mehr");
  assert.deepEqual(JSON.parse(calls[0].body), {
    phone_numbers: [{ phone_number: "+12025550101" }],
    connection_id: "conn_1",
    customer_reference: "hermes-num_x",
  });
  const aufloesung = calls.find((call) => call.url.startsWith(`${API_BASE}/v2/phone_numbers?`));
  assert.equal(aufloesung.method, "GET");
  assert.match(decodeURIComponent(aufloesung.url), /filter\[phone_number\]=\+12025550101/);
});

test("orderNumber ohne connectionId: KEIN connection_id im Order-Body", async () => {
  const calls = stubFetch(orderResponder);
  const res = await prov
    .orderNumber({ e164: "+12025550101", customerReference: "hermes-num_x" })
    .catch((fehler) => ({ fehler: fehler.message }));
  assert.equal(res.providerNumberId, "num_abc", "eine Bestellung mit Kundenreferenz wird angenommen");
  assert.deepEqual(JSON.parse(calls[0].body), {
    phone_numbers: [{ phone_number: "+12025550101" }],
    customer_reference: "hermes-num_x",
  });
});

test("releaseNumber: DELETE /v2/phone_numbers/{id}", async () => {
  const calls = stubFetch({ json: {} });
  await prov.releaseNumber("num_abc");
  assert.equal(calls[0].method, "DELETE");
  assert.equal(calls[0].url, `${API_BASE}/v2/phone_numbers/num_abc`);
});

test("releaseNumber 404: err.providerStatus=404 (Reconciler wertet als Konvergenz)", async () => {
  stubFetch({ ok: false, status: 404 });
  await assert.rejects(
    () => prov.releaseNumber("num_abc"),
    (err) => {
      assert.equal(err.providerStatus, 404);
      assert.match(err.message, /HTTP 404/);
      return true;
    },
  );
});

test("releaseNumber 500: err.providerStatus=500 (Reconciler wertet als echten Fehler, Retry)", async () => {
  stubFetch({ ok: false, status: 500 });
  await assert.rejects(
    () => prov.releaseNumber("num_abc"),
    (err) => {
      assert.equal(err.providerStatus, 500);
      assert.match(err.message, /HTTP 500/);
      return true;
    },
  );
});

test("orderNumber: HTTP-Fehler wirft MIT Status, OHNE API-Key (Regel 4)", async () => {
  stubFetch({ ok: false, status: 402 });
  await assert.rejects(
    () => prov.orderNumber({ e164: "+12025550101", customerReference: "hermes-num_x" }),
    (err) => {
      assert.match(err.message, /HTTP 402/);
      assert.ok(!err.message.includes(API_KEY));
      return true;
    },
  );
});

test("fail-closed: ohne TELNYX_API_KEY wirft jede Methode (kein Live-Call)", async () => {
  stubFetch({ json: { data: [] } });
  const saved = config.telephony.telnyxApiKey;
  config.telephony.telnyxApiKey = "";
  try {
    await assert.rejects(() => prov.searchNumbers({ countryCode: "US" }), /TELNYX_API_KEY fehlt/);
    await assert.rejects(
      () => prov.orderNumber({ e164: "+1", customerReference: "hermes-num_x" }),
      (fehler) => {
        assert.match(fehler.message, /TELNYX_API_KEY fehlt/);
        return true;
      },
    );
    await assert.rejects(() => prov.releaseNumber("x"), /TELNYX_API_KEY fehlt/);
  } finally {
    config.telephony.telnyxApiKey = saved;
  }
});

test("registry.numberProvisioning: telnyx -> Adapter, unbekannt -> wirft (fail-closed)", () => {
  assert.equal(numberProvisioning(PROVIDER.TELNYX), prov);
  assert.equal(numberProvisioning(), prov, "Default telnyx");
  assert.throws(() => numberProvisioning("altanbieter"), /nicht unterstuetzt/);
});

const PAYMENT_402_BODY = JSON.stringify({
  errors: [{ code: "10015", title: "Payment required", detail: "Account balance too low" }],
});

test("orderNumber 402: Telnyx errors[].code/title/detail landen in der Meldung (Diagnose)", async () => {
  stubFetch({ ok: false, status: 402, text: PAYMENT_402_BODY });
  await assert.rejects(
    () => prov.orderNumber({ e164: "+12025550101", connectionId: "conn_1", customerReference: "hermes-num_x" }),
    (err) => {
      assert.match(err.message, /HTTP 402/);
      assert.match(err.message, /10015/);
      assert.match(err.message, /Payment required/);
      assert.match(err.message, /Account balance too low/);
      return true;
    },
  );
});

test("orderNumber 402: weder API-Key noch Telefonnummer (PII) in der Meldung (Regel 4)", async () => {
  stubFetch({ ok: false, status: 402, text: PAYMENT_402_BODY });
  await assert.rejects(
    () => prov.orderNumber({ e164: "+12025550101", connectionId: "conn_1", customerReference: "hermes-num_x" }),
    (err) => {
      assert.ok(!err.message.includes(API_KEY), "API-Key darf nicht leaken");
      assert.ok(!err.message.includes("+12025550101"), "Telefonnummer (PII) darf nicht leaken");
      return true;
    },
  );
});

test("orderNumber 402 mit kaputtem/leerem Body: Fallback auf status-only, throw bleibt", async () => {
  stubFetch({ ok: false, status: 402, text: "<html>upstream error</html>" });
  await assert.rejects(
    () => prov.orderNumber({ e164: "+12025550101", customerReference: "hermes-num_x" }),
    (err) => {
      assert.match(err.message, /Telnyx orderNumber fehlgeschlagen: HTTP 402/);
      assert.ok(!err.message.includes("("), "kein Detail-Block bei unparsbarem Body");
      assert.ok(!err.message.includes("upstream error"), "kein Rohtext-Dump (Leak-Schutz)");
      return true;
    },
  );
  stubFetch({ ok: false, status: 402, text: "" });
  await assert.rejects(
    () => prov.orderNumber({ e164: "+12025550101", customerReference: "hermes-num_x" }),
    /Telnyx orderNumber fehlgeschlagen: HTTP 402$/,
  );
});

const REGULATORY_422_BODY = JSON.stringify({
  errors: [{ code: "10009", title: "Regulatory requirements not met" }],
});

test("DID-08 (Charakterisierung, gruen) - eine 422-Regulatory-Ablehnung traegt keinen providerStatus", async () => {
  stubFetch({ ok: false, status: 422, text: REGULATORY_422_BODY });
  await assert.rejects(
    () => prov.orderNumber({ e164: "+12025550123", connectionId: "conn_1", customerReference: "hermes-num_x" }),
    (err) => {
      assert.match(err.message, /HTTP 422/);
      assert.equal(err.providerStatus, undefined, "kein strukturierter Status am Kauf-Fehler");
      assert.equal(err.providerCode, "10009", "nur der rohe Telnyx-Code ist maschinenlesbar");
      return true;
    },
  );
});

test("DID-09 (Mechanismus, gruen) - searchNumbers setzt filter[phone_number_type] genau dann, wenn ein type kommt", async () => {
  const mitTyp = stubFetch({ json: { data: [] } });
  await prov.searchNumbers({ countryCode: "US", type: "local" });
  assert.match(decodeURIComponent(mitTyp[0].url), /filter\[phone_number_type\]=local/);

  const ohneTyp = stubFetch({ json: { data: [] } });
  await prov.searchNumbers({ countryCode: "US" });
  assert.doesNotMatch(decodeURIComponent(ohneTyp[0].url), /filter\[phone_number_type\]/);
});
