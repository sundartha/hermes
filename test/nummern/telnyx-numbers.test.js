import { test } from "node:test";
import assert from "node:assert/strict";

const API_BASE = "https://telnyx.test";
const API_KEY = "KEYtest-secret-do-not-leak";
process.env.TELNYX_API_BASE = API_BASE;
process.env.TELNYX_API_KEY = API_KEY;

const { numberProvisioning } = await import("../../src/telephony/registry.ts");
const { CENTS_PER_EUR, MICRO_CENTS_PER_CENT } = await import("../../src/begriffe/abrechnung.ts");
const { config } = await import("../../src/config.ts");

const prov = numberProvisioning();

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

const NUMMER = "+12025550101";
const ANGENOMMENE_BESTELLUNG = '{"data":{"status":"pending","phone_numbers":[{"phone_number":"+12025550101"}]}}';
const GEFUNDENE_NUMMER = '{"data":[{"id":"num_abc","phone_number":"+12025550101"}]}';

const antworteMit = (text) => {
  global.fetch = async () => new Response(text, { status: 200 });
};

const antworteAufKauf = ({ bestellung, aufloesung }) => {
  global.fetch = async (_url, { method }) => new Response(method === "POST" ? bestellung : aufloesung, { status: 200 });
};

const kaufe = () => prov.orderNumber({ e164: NUMMER, customerReference: "hermes-num_x" });

const mitLaufenderUhr = async (t, vorgang) => {
  let fertig = false;
  const ende = vorgang.finally(() => {
    fertig = true;
  });
  while (!fertig) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1000);
  }
  return ende;
};

for (const antwort of ["null", '{"data":"x"}', '{"data":{}}', '{"data":[null]}'])
  test(`Nummernsuche: antwortet Telnyx mit ${antwort}, scheitert die Suche, statt Treffer oder „nichts frei“ zu melden`, async () => {
    antworteMit(antwort);
    await assert.rejects(() => prov.searchNumbers({ countryCode: "US" }));
  });

for (const antwort of ["<html>Wartung</html>", "{}", '{"data":null}'])
  test(`Nummernsuche: antwortet Telnyx mit ${antwort}, gibt es keine Treffer`, async () => {
    antworteMit(antwort);
    assert.deepEqual(await prov.searchNumbers({ countryCode: "US" }), []);
  });

for (const preis of ['"gratis"', "[]", '{"upfront_cost":1,"monthly_cost":1,"currency":"USD"}'])
  test(`Nummernsuche: nennt Telnyx als Preis ${preis}, erscheint die Nummer ohne Preis`, async () => {
    antworteMit(`{"data":[{"phone_number":"+12025550101","cost_information":${preis}}]}`);
    assert.deepEqual(await prov.searchNumbers({ countryCode: "US" }), [{ e164: "+12025550101" }]);
  });

for (const aufloesung of ["null", '{"data":"x"}', '{"data":{}}', '{"data":[null]}'])
  test(`Nummernkauf: ist die Bestellung angenommen und die Nummernabfrage danach ergibt ${aufloesung}, gilt die Bestellung als offen`, async () => {
    antworteAufKauf({ bestellung: ANGENOMMENE_BESTELLUNG, aufloesung });
    await assert.rejects(kaufe, { bestellungOffen: true });
  });

test("Nummernkauf: nennt Telnyx zuerst eine andere Nummer und dann die gekaufte, gehört die gemerkte ID zur gekauften", async () => {
  antworteAufKauf({
    bestellung: ANGENOMMENE_BESTELLUNG,
    aufloesung: '{"data":[{"id":"num_nachbar","phone_number":"+120255501012"},{"id":"num_abc","phone_number":"+12025550101"}]}',
  });
  assert.deepEqual(await kaufe(), { e164: "+12025550101", providerNumberId: "num_abc" });
});

test("Nummernkauf: nennt Telnyx immer nur eine andere Nummer, gilt die Bestellung als offen und die fremde ID wird nicht übernommen", async (t) => {
  antworteAufKauf({
    bestellung: ANGENOMMENE_BESTELLUNG,
    aufloesung: '{"data":[{"id":"num_nachbar","phone_number":"+120255501012"}]}',
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ausgang = await mitLaufenderUhr(
    t,
    kaufe().then(
      (gekauft) => ({ gekauft }),
      ({ bestellungOffen }) => ({ bestellungOffen }),
    ),
  );
  assert.deepEqual(ausgang, { bestellungOffen: true });
});

test("Nummernkauf: antwortet Telnyx auf die Bestellung mit JSON null, scheitert der Kauf mit diesem Grund und gilt nicht als offen", async () => {
  antworteAufKauf({ bestellung: "null", aufloesung: GEFUNDENE_NUMMER });
  await assert.rejects(kaufe, (fehler) => {
    assert.match(fehler.message, /JSON null/);
    assert.equal(fehler.bestellungOffen, undefined);
    return true;
  });
});

for (const bestellung of [
  "<html>Wartung</html>",
  '{"data":null}',
  '{"data":"x"}',
  '{"data":{"phone_numbers":[]}}',
  '{"data":{"phone_numbers":"x"}}',
  '{"data":{"phone_numbers":[null]}}',
])
  test(`Nummernkauf: antwortet Telnyx auf die Bestellung mit ${bestellung}, gilt die angefragte Nummer als gekauft`, async () => {
    antworteAufKauf({ bestellung, aufloesung: GEFUNDENE_NUMMER });
    assert.deepEqual(await kaufe(), { e164: "+12025550101", providerNumberId: "num_abc" });
  });

for (const { antwort, bestellungen } of [
  { antwort: '{"data":null}', bestellungen: [] },
  { antwort: '{"data":{}}', bestellungen: [] },
  { antwort: '{"data":[null]}', bestellungen: [] },
  { antwort: '{"data":[{"status":"pending","customer_reference":"hermes-num_x"}]}', bestellungen: [{ status: "pending", e164: null }] },
  { antwort: '{"data":[{"status":"pending","customer_reference":"hermes-num_x","phone_numbers":"x"}]}', bestellungen: [{ status: "pending", e164: null }] },
])
  test(`Bestellungen zur Referenz: antwortet Telnyx mit ${antwort}, sind es ${JSON.stringify(bestellungen)}`, async () => {
    antworteMit(antwort);
    assert.deepEqual(await prov.bestellungenZurReferenz("hermes-num_x"), bestellungen);
  });

test("Bestellungen zur Referenz: antwortet Telnyx mit JSON null, gibt es einen Fehler statt „keine Bestellung“", async () => {
  antworteMit("null");
  await assert.rejects(() => prov.bestellungenZurReferenz("hermes-num_x"));
});

test("Nummernliste von Telnyx: ist ein Eintrag null, gibt es einen Fehler statt einer lückenhaften Liste", async () => {
  antworteMit('{"data":[null],"meta":{"total_pages":1}}');
  await assert.rejects(() => prov.alleNummern());
});

test("Nummernliste von Telnyx: kommt statt der Liste eine Wartungsseite, nennt der Fehler die fehlende Liste", async () => {
  antworteMit("<html>Wartung</html>");
  await assert.rejects(() => prov.alleNummern(), { message: "Telnyx alleNummern: Antwort ohne Liste" });
});

test("Nummernliste von Telnyx: steht die Seitenzahl als Text da, gibt es einen Fehler statt einer halben Liste", async () => {
  antworteMit('{"data":[],"meta":{"total_pages":"1"}}');
  await assert.rejects(() => prov.alleNummern(), { message: "Telnyx alleNummern: Antwort ohne Seitenzahl" });
});
