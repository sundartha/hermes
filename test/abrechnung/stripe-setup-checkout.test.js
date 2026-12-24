import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import { stripeBilling } from "../../src/billing/eingang.ts";
import { CustomerMissingError } from "../../src/billing/errors.ts";
import { makeStripeStub } from "../helpers.js";

const SECRET = "sk_test_geheim_leak_probe";

const withStripeStub = makeStripeStub(config, SECRET);

const okJson = (body) => ({ ok: true, status: 200, json: async () => body });

const errJson = (status, body) => ({
  ok: false,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

test("createCustomer: POST /v1/customers, Bearer + form-urlencoded, metadata[tenant_ref], parst customerId", async () => {
  let captured;
  const result = await withStripeStub(
    async (url, opts) => {
      captured = { url, opts };
      return okJson({ id: "cus_new1" });
    },
    () => stripeBilling.createCustomer({ tenantRef: "tenant_a" }),
  );
  assert.ok(captured.url.endsWith("/v1/customers"), "URL endet auf /v1/customers");
  assert.equal(captured.opts.method, "POST");
  assert.equal(captured.opts.headers.Authorization, `Bearer ${SECRET}`);
  assert.equal(captured.opts.headers["Content-Type"], "application/x-www-form-urlencoded");
  assert.equal(captured.opts.body.get("metadata[tenant_ref]"), "tenant_a");
  assert.deepEqual(result, { customerId: "cus_new1" });
});

test("Leak-Guard: Nicht-2xx -> wirft mit HTTP-Status, OHNE Secret-Key (createCustomer)", async () => {
  await withStripeStub(
    async () => ({ ok: false, status: 402, json: async () => ({}) }),
    () =>
      assert.rejects(
        () => stripeBilling.createCustomer({ tenantRef: "tenant_a" }),
        (err) => {
          assert.match(err.message, /HTTP 402/);
          assert.doesNotMatch(err.message, /sk_test|Bearer/, "Secret-Key/Bearer darf nicht leaken");
          return true;
        },
      ),
  );
});

test("createSubscriptionCheckoutSession: mode=subscription + line_items + allow_promotion_codes + subscription_data-Metadata, ohne festen Idempotency-Key (sonst gäbe Stripe nach Starter→Business→Starter die ungültige alte Sitzung zurück)", async () => {
  let captured;
  const result = await withStripeStub(
    async (url, opts) => {
      captured = { url, opts };
      return okJson({ id: "cs_sub_1", url: "https://stripe.test/c/cs_sub_1" });
    },
    () =>
      stripeBilling.createSubscriptionCheckoutSession({
        tenantRef: "tenant_a",
        customerId: "cus_new1",
        priceId: "price_starter",
        planSlug: "starter",
        oberflaeche: { art: "seite", successUrl: "https://agent.test/ok", cancelUrl: "https://agent.test/no" },
      }),
  );
  assert.ok(captured.url.endsWith("/v1/checkout/sessions"));
  assert.equal(captured.opts.method, "POST");
  assert.equal(captured.opts.headers.Authorization, `Bearer ${SECRET}`);
  assert.equal(captured.opts.headers["Content-Type"], "application/x-www-form-urlencoded");
  assert.equal("Idempotency-Key" in captured.opts.headers, false, "kein Idempotency-Key-Header");
  assert.equal(captured.opts.body.get("mode"), "subscription");
  assert.equal(captured.opts.body.get("customer"), "cus_new1");
  assert.equal(captured.opts.body.get("line_items[0][price]"), "price_starter");
  assert.equal(captured.opts.body.get("line_items[0][quantity]"), "1");
  assert.equal(captured.opts.body.get("allow_promotion_codes"), "true");
  assert.equal(captured.opts.body.get("success_url"), "https://agent.test/ok");
  assert.equal(captured.opts.body.get("cancel_url"), "https://agent.test/no");
  assert.equal(captured.opts.body.get("metadata[tenant_ref]"), "tenant_a");
  assert.equal(captured.opts.body.get("subscription_data[metadata][tenant_ref]"), "tenant_a");
  assert.equal(captured.opts.body.get("subscription_data[metadata][plan_slug]"), "starter");
  assert.equal(captured.opts.body.get("currency"), null, "subscription-Mode: Price bestimmt Waehrung");
  assert.deepEqual(result, { url: "https://stripe.test/c/cs_sub_1", sessionId: "cs_sub_1" });
});

test("createSubscriptionCheckoutSession: Nicht-2xx -> wirft HTTP-Status, OHNE Secret-Key", async () => {
  await withStripeStub(
    async () => ({ ok: false, status: 402, json: async () => ({}) }),
    () =>
      assert.rejects(
        () =>
          stripeBilling.createSubscriptionCheckoutSession({
            tenantRef: "tenant_a",
            customerId: "cus_new1",
            priceId: "price_starter",
            planSlug: "starter",
            oberflaeche: { art: "seite", successUrl: "https://agent.test/ok", cancelUrl: "https://agent.test/no" },
          }),
        (err) => {
          assert.match(err.message, /HTTP 402/);
          assert.doesNotMatch(err.message, /sk_test|Bearer/);
          return true;
        },
      ),
  );
});

test("createSubscriptionCheckoutSession: Stripe resource_missing/customer -> CustomerMissingError, Message wie generisch, kein Secret-Leak", async () => {
  await withStripeStub(
    async () =>
      errJson(400, {
        error: { code: "resource_missing", param: "customer", message: "No such customer: 'cus_x'" },
      }),
    () =>
      assert.rejects(
        () =>
          stripeBilling.createSubscriptionCheckoutSession({
            tenantRef: "tenant_a",
            customerId: "cus_x",
            priceId: "price_starter",
            planSlug: "starter",
            oberflaeche: { art: "seite", successUrl: "https://agent.test/ok", cancelUrl: "https://agent.test/no" },
          }),
        (err) => {
          assert.ok(err instanceof CustomerMissingError);
          assert.match(err.message, /HTTP 400/);
          assert.doesNotMatch(err.message, /sk_test|Bearer/, "Secret-Key/Bearer darf nicht leaken");
          return true;
        },
      ),
  );
});

test("createSubscriptionCheckoutSession: resource_missing auf einem ANDEREN param (price) -> generischer Error, NICHT CustomerMissingError (Praezisions-Guard)", async () => {
  await withStripeStub(
    async () => errJson(400, { error: { code: "resource_missing", param: "price" } }),
    () =>
      assert.rejects(
        () =>
          stripeBilling.createSubscriptionCheckoutSession({
            tenantRef: "tenant_a",
            customerId: "cus_x",
            priceId: "price_gone",
            planSlug: "starter",
            oberflaeche: { art: "seite", successUrl: "https://agent.test/ok", cancelUrl: "https://agent.test/no" },
          }),
        (err) => {
          assert.equal(err instanceof CustomerMissingError, false, "nur code+param=customer heilt");
          assert.match(err.message, /HTTP 400/);
          return true;
        },
      ),
  );
});

test("retrieveSubscription: GET /v1/subscriptions/<id> liefert Tarif, Status und Kündigung, ohne Befreiung von der Einrichtungsgebühr", async () => {
  let captured;
  const result = await withStripeStub(
    async (url, opts) => {
      captured = { url, opts };
      return okJson({
        metadata: { plan_slug: "starter" },
        latest_invoice: { total: 0 },
        status: "active",
      });
    },
    () => stripeBilling.retrieveSubscription("sub_1"),
  );
  assert.ok(captured.url.includes("/v1/subscriptions/sub_1"), "URL traegt die subscription_id");
  assert.equal(captured.opts.method, "GET");
  assert.equal(captured.opts.headers.Authorization, `Bearer ${SECRET}`);
  assert.deepEqual(
    result,
    { planSlug: "starter", status: "active", cancelAtPeriodEnd: null },
    "das Abo von Stripe trägt keine Befreiung von der Einrichtungsgebühr mehr",
  );
});

test("retrieveSubscription: fehlender plan_slug -> planSlug:null (Bestand unveraendert)", async () => {
  const result = await withStripeStub(
    async () => okJson({ latest_invoice: { total: 0 } }),
    () => stripeBilling.retrieveSubscription("sub_4"),
  );
  assert.deepEqual(result, { planSlug: null, status: null, cancelAtPeriodEnd: null }, "ohne plan_slug bleibt der Tarif leer, eine Befreiung gibt es nicht");
});

test("retrieveSubscription: cancel_at_period_end true/false -> cancelAtPeriodEnd als Wahrheitswert", async () => {
  const gekuendigt = await withStripeStub(
    async () => okJson({ status: "active", cancel_at_period_end: true }),
    () => stripeBilling.retrieveSubscription("sub_5"),
  );
  assert.equal(gekuendigt.cancelAtPeriodEnd, true, "Kündigung zum Periodenende wird gemeldet");
  const laufend = await withStripeStub(
    async () => okJson({ status: "active", cancel_at_period_end: false }),
    () => stripeBilling.retrieveSubscription("sub_6"),
  );
  assert.equal(laufend.cancelAtPeriodEnd, false, "laufendes Abo meldet false, nicht null");
});

test("createSubscriptionCheckoutSession: Fehlerkoerper null -> Fehler mit Status, kein TypeError", async () => {
  await assert.rejects(
    withStripeStub(async () => errJson(400, null), () =>
      stripeBilling.createSubscriptionCheckoutSession({
        tenantRef: "t_raender",
        customerId: "cus_raender",
        priceId: "price_raender",
        planSlug: "starter",
        oberflaeche: { art: "seite", successUrl: "https://example.test/ok", cancelUrl: "https://example.test/no" },
      }),
    ),
    (err) => {
      assert.ok(!(err instanceof TypeError));
      assert.equal(err.providerStatus, 400);
      return true;
    },
  );
});

async function mitBillingWert(schluessel, wert, fn) {
  const gesichert = config.billing[schluessel];
  config.billing[schluessel] = wert;
  try {
    return await fn();
  } finally {
    config.billing[schluessel] = gesichert;
  }
}

function zaehlendeAnfrage() {
  const aufrufe = [];
  const fetchImpl = async (url, opts) => {
    aufrufe.push({ url, waehrung: opts.body?.get("currency"), auth: opts.headers.Authorization });
    return okJson({ id: "cus_1", url: "https://stripe.test/c" });
  };
  return { aufrufe, fetchImpl };
}

const SITZUNG_ARGUMENTE = {
  tenantRef: "tenant_a",
  customerId: "cus_1",
  priceId: "price_1",
  planSlug: "starter",
  oberflaeche: { art: "seite", successUrl: "https://agent.test/ok", cancelUrl: "https://agent.test/no" },
};

test("Konfiguration: ein Schluessel ohne Zeichenkette gilt als fehlend und es geht keine Anfrage raus", async () => {
  const { aufrufe, fetchImpl } = zaehlendeAnfrage();
  await assert.rejects(
    withStripeStub(fetchImpl, () =>
      mitBillingWert("stripeSecretKey", undefined, () => stripeBilling.createCustomer({ tenantRef: "tenant_a" })),
    ),
    { message: "Stripe Billing: STRIPE_SECRET_KEY fehlt" },
  );
  assert.deepEqual(aufrufe, []);
});

test("Konfiguration: ein leerer Schluessel gilt als fehlend und es geht keine Anfrage raus", async () => {
  const { aufrufe, fetchImpl } = zaehlendeAnfrage();
  await assert.rejects(
    withStripeStub(fetchImpl, () =>
      mitBillingWert("stripeSecretKey", "", () => stripeBilling.createCustomer({ tenantRef: "tenant_a" })),
    ),
    { message: "Stripe Billing: STRIPE_SECRET_KEY fehlt" },
  );
  assert.deepEqual(aufrufe, []);
});

test("Konfiguration: ohne Stripe-Adresse geht keine Anfrage an eine Adresse 'undefined' raus", async () => {
  const { aufrufe, fetchImpl } = zaehlendeAnfrage();
  await assert.rejects(
    withStripeStub(fetchImpl, () =>
      mitBillingWert("stripeApiBase", undefined, () => stripeBilling.createCustomer({ tenantRef: "tenant_a" })),
    ),
    { name: "ZodError" },
  );
  assert.deepEqual(aufrufe, []);
});

const unlesbar = () => ({
  ok: true,
  status: 200,
  json: async () => {
    throw new SyntaxError("kein JSON");
  },
});

const MIT_UNLESBARER_ANTWORT = [
  ["createCustomer", () => stripeBilling.createCustomer({ tenantRef: "tenant_a" }), { customerId: undefined }],
  ["createSubscriptionCheckoutSession", () => stripeBilling.createSubscriptionCheckoutSession(SITZUNG_ARGUMENTE), {
    url: undefined,
    sessionId: undefined,
  }],
  ["retrievePriceAmount", () => stripeBilling.retrievePriceAmount("price_1"), { unitAmountCents: null, currency: null }],
  ["retrieveSubscription", () => stripeBilling.retrieveSubscription("sub_1"), {
    planSlug: null,
    status: null,
    cancelAtPeriodEnd: null,
  }],
];

for (const [name, aufruf, erwartet] of MIT_UNLESBARER_ANTWORT) {
  test(`Antwort ohne lesbaren Koerper: ${name} liefert leere Felder statt eines Absturzes`, async () => {
    const ergebnis = await withStripeStub(async () => unlesbar(), aufruf);
    assert.deepEqual(ergebnis, erwartet);
  });
}

test("Fehlermeldung ohne Detail: HTTP-Status steht ohne Nachsatz und ohne Leerzeichen am Ende", async () => {
  await assert.rejects(
    withStripeStub(async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "" }), () =>
      stripeBilling.retrievePriceAmount("price_1"),
    ),
    { message: "Stripe retrievePriceAmount fehlgeschlagen: HTTP 503" },
  );
});

test("retrievePaymentMethodType: Karte liefert 'card', unlesbare Antwort liefert null", async () => {
  const karte = await withStripeStub(async () => okJson({ type: "card" }), () =>
    stripeBilling.retrievePaymentMethodType("pm_1"),
  );
  assert.equal(karte, "card");
  const unlesbarErgebnis = await withStripeStub(async () => unlesbar(), () =>
    stripeBilling.retrievePaymentMethodType("pm_1"),
  );
  assert.equal(unlesbarErgebnis, null);
});

const WIDERRUF_SESSION = {
  tenantRef: "tenant_a",
  customerId: "cus_1",
  priceId: "price_starter",
  planSlug: "starter",
  oberflaeche: { art: "seite", successUrl: "https://agent.test/ok", cancelUrl: "https://agent.test/no" },
};

async function widerrufBody(extra) {
  let captured;
  await withStripeStub(
    async (_url, opts) => {
      captured = opts.body;
      return okJson({ id: "cs_1", url: "https://stripe.test/c/cs_1" });
    },
    () => stripeBilling.createSubscriptionCheckoutSession({ ...WIDERRUF_SESSION, ...extra }),
  );
  return captured;
}

test("Stripe-Anfrage: ohne Zustimmung keine Widerruf-Metadaten", async () => {
  const body = await widerrufBody({});
  assert.equal(body.get("metadata[widerruf_beginn_at]"), null);
  assert.equal(body.get("metadata[widerruf_beginn_text]"), null);
  assert.equal(body.get("subscription_data[metadata][widerruf_beginn_at]"), null);
  assert.equal(body.get("subscription_data[metadata][widerruf_beginn_text]"), null);
});

test("Stripe-Anfrage: direkte Aufrufe ohne locale schicken weder locale noch preferred_locales", async () => {
  const abo = await widerrufBody({});
  assert.equal(abo.get("locale"), null);
  assert.deepEqual([...abo.keys()].filter((feld) => feld.startsWith("preferred_locales")), []);
});

test("Stripe-Anfrage: Bezahlseite ohne locale zeigt neben dem Zustimmungshaken den englischen Widerrufs-Wortlaut", async () => {
  const feld = "custom_text[terms_of_service_acceptance][message]";
  const ohneLocale = (await widerrufBody({})).get(feld);
  const englisch = (await widerrufBody({ locale: "en" })).get(feld);
  assert.match(englisch, /withdrawal/, "der englische Wortlaut spricht vom Widerrufsrecht");
  assert.equal(ohneLocale, englisch);
});

const STEUERFELDER = {
  "automatic_tax[enabled]": "true",
  billing_address_collection: "required",
  "customer_update[address]": "auto",
  "customer_update[name]": "auto",
  "tax_id_collection[enabled]": "true",
};

function werteVon(body, felder) {
  return Object.fromEntries(Object.keys(felder).map((feld) => [feld, body.get(feld)]));
}

test("Stripe-Anfrage: Buchung ohne Einrichtungsposition und ohne locale lässt Stripe die Umsatzsteuer berechnen", async () => {
  const body = await widerrufBody({});
  assert.deepEqual(
    werteVon(body, STEUERFELDER),
    STEUERFELDER,
    "Stripe berechnet die Steuer, fragt Rechnungsadresse und USt-IdNr. ab und speichert Adresse und Name am Kunden",
  );
});

test("Stripe-Anfrage: Buchung mit Einrichtungsposition und locale=de lässt Stripe die Umsatzsteuer berechnen und behält Position und Sprache", async () => {
  const body = await widerrufBody({ einrichtungPriceId: "price_einrichtung", locale: "de" });
  const erwartet = {
    ...STEUERFELDER,
    "line_items[0][price]": "price_starter",
    "line_items[0][quantity]": "1",
    "line_items[1][price]": "price_einrichtung",
    "line_items[1][quantity]": "1",
    locale: "de",
  };
  assert.deepEqual(
    werteVon(body, erwartet),
    erwartet,
    "Stripe berechnet die Steuer auch mit Einrichtungsposition; Positionen und Sprache bleiben erhalten",
  );
});

const OFFENE_LISTE = (data, weitere = false) => okJson({ object: "list", data, has_more: weitere });

test("listOpenCheckoutSessions: GET /v1/checkout/sessions nur für diesen Kunden und nur offene, liefert deren Kennungen", async () => {
  let captured;
  const offene = await withStripeStub(
    async (url, opts) => {
      captured = { url: new URL(url), opts };
      return OFFENE_LISTE([{ id: "cs_offen_1", status: "open" }, { id: "cs_offen_2", status: "open" }]);
    },
    () => stripeBilling.listOpenCheckoutSessions("cus_eigen"),
  );
  assert.equal(captured.url.pathname, "/v1/checkout/sessions");
  assert.equal(captured.opts.method ?? "GET", "GET");
  assert.equal(captured.opts.headers.Authorization, `Bearer ${SECRET}`);
  assert.equal(captured.url.searchParams.get("customer"), "cus_eigen", "nur Sitzungen des eigenen Kunden");
  assert.equal(captured.url.searchParams.get("status"), "open", "nur offene Sitzungen");
  assert.equal(captured.url.searchParams.get("limit"), "100");
  assert.deepEqual(
    offene.map((sitzung) => sitzung.id),
    ["cs_offen_1", "cs_offen_2"],
  );
});

test("listOpenCheckoutSessions: keine offene Sitzung -> leere Liste", async () => {
  const offene = await withStripeStub(async () => OFFENE_LISTE([]), () =>
    stripeBilling.listOpenCheckoutSessions("cus_eigen"),
  );
  assert.deepEqual(offene, []);
});

const UNBRAUCHBARE_LISTEN = [
  ["mehr als eine Seite (has_more)", () => OFFENE_LISTE([{ id: "cs_1" }], true)],
  ["data fehlt", () => okJson({ object: "list", has_more: false })],
  ["data ist kein Array", () => okJson({ object: "list", data: { id: "cs_1" }, has_more: false })],
  ["Eintrag ohne id", () => OFFENE_LISTE([{ status: "open" }])],
  ["Körper nicht lesbar", () => unlesbar()],
];

for (const [fall, antwort] of UNBRAUCHBARE_LISTEN) {
  test(`listOpenCheckoutSessions: ${fall} -> wirft statt eine leere Liste vorzutäuschen (sonst bliebe ein offenes Fenster bezahlbar)`, async () => {
    let gefragt = false;
    await assert.rejects(
      withStripeStub(
        async () => {
          gefragt = true;
          return antwort();
        },
        () => stripeBilling.listOpenCheckoutSessions("cus_eigen"),
      ),
    );
    assert.equal(gefragt, true, "die Liste wurde bei Stripe abgefragt und ihre Antwort verworfen");
  });
}

test("listOpenCheckoutSessions: Stripe-Fehler -> wirft mit HTTP-Status, ohne Secret-Key", async () => {
  await assert.rejects(
    withStripeStub(async () => errJson(500, { error: { type: "api_error" } }), () =>
      stripeBilling.listOpenCheckoutSessions("cus_eigen"),
    ),
    (err) => {
      assert.match(err.message, /HTTP 500/);
      assert.doesNotMatch(err.message, /sk_test|Bearer/, "Secret-Key/Bearer darf nicht leaken");
      return true;
    },
  );
});

test("listOpenCheckoutSessions: Stripe kennt den Kunden nicht (resource_missing/customer) -> CustomerMissingError für die Selbstheilung", async () => {
  await assert.rejects(
    withStripeStub(
      async () => errJson(400, { error: { code: "resource_missing", param: "customer", message: "No such customer: 'cus_weg'" } }),
      () => stripeBilling.listOpenCheckoutSessions("cus_weg"),
    ),
    (err) => {
      assert.ok(err instanceof CustomerMissingError);
      assert.doesNotMatch(err.message, /sk_test|Bearer/);
      return true;
    },
  );
});

test("expireCheckoutSession: POST /v1/checkout/sessions/<id>/expire mit Bearer", async () => {
  let captured;
  await withStripeStub(
    async (url, opts) => {
      captured = { url: new URL(url), opts };
      return okJson({ id: "cs_alt", status: "expired" });
    },
    () => stripeBilling.expireCheckoutSession("cs_alt"),
  );
  assert.equal(captured.url.pathname, "/v1/checkout/sessions/cs_alt/expire");
  assert.equal(captured.opts.method, "POST");
  assert.equal(captured.opts.headers.Authorization, `Bearer ${SECRET}`);
});

test("expireCheckoutSession: Stripe lehnt ab -> wirft mit HTTP-Status, ohne Secret-Key", async () => {
  await assert.rejects(
    withStripeStub(
      async () => errJson(400, { error: { type: "invalid_request_error", message: "Session is not open" } }),
      () => stripeBilling.expireCheckoutSession("cs_bezahlt"),
    ),
    (err) => {
      assert.match(err.message, /HTTP 400/);
      assert.doesNotMatch(err.message, /sk_test|Bearer/);
      return true;
    },
  );
});

test("retrieveCheckoutSession: GET /v1/checkout/sessions/<id> mit Bearer", async () => {
  let captured;
  await withStripeStub(
    async (url, opts) => {
      captured = { url: new URL(url), opts };
      return okJson({ id: "cs_alt", object: "checkout.session", status: "complete" });
    },
    () => stripeBilling.retrieveCheckoutSession("cs_alt"),
  );
  assert.equal(captured.url.pathname, "/v1/checkout/sessions/cs_alt");
  assert.equal(captured.opts.method ?? "GET", "GET");
  assert.equal(captured.opts.headers.Authorization, `Bearer ${SECRET}`);
});

for (const status of ["open", "complete", "expired"]) {
  test(`retrieveCheckoutSession: Stripe meldet status=${status} -> liefert "${status}"`, async () => {
    const gelesen = await withStripeStub(
      async () => okJson({ id: "cs_alt", object: "checkout.session", status }),
      () => stripeBilling.retrieveCheckoutSession("cs_alt"),
    );
    assert.equal(gelesen.status, status);
  });
}

const UNBRAUCHBARE_SITZUNGEN = [
  ["unbekannter Status", () => okJson({ id: "cs_alt", status: "irgendwas" })],
  ["Status fehlt", () => okJson({ id: "cs_alt" })],
  ["Körper nicht lesbar", () => unlesbar()],
];

for (const [fall, antwort] of UNBRAUCHBARE_SITZUNGEN) {
  test(`retrieveCheckoutSession: ${fall} -> wirft statt einen Status zu raten (sonst entstünde neben einem offenen Fenster ein zweites)`, async () => {
    let gefragt = false;
    await assert.rejects(
      withStripeStub(
        async () => {
          gefragt = true;
          return antwort();
        },
        () => stripeBilling.retrieveCheckoutSession("cs_alt"),
      ),
    );
    assert.equal(gefragt, true, "die Sitzung wurde bei Stripe gelesen und ihre Antwort verworfen");
  });
}

test("retrieveCheckoutSession: Stripe-Fehler -> wirft mit HTTP-Status, ohne Secret-Key", async () => {
  await assert.rejects(
    withStripeStub(async () => errJson(500, { error: { type: "api_error" } }), () =>
      stripeBilling.retrieveCheckoutSession("cs_alt"),
    ),
    (err) => {
      assert.match(err.message, /HTTP 500/);
      assert.doesNotMatch(err.message, /sk_test|Bearer/, "Secret-Key/Bearer darf nicht leaken");
      return true;
    },
  );
});

for (const [vorgang, aufruf] of [
  ["retrieveCheckoutSession", () => stripeBilling.retrieveCheckoutSession("cs_x")],
  ["setCheckoutSessionMetadata", () => stripeBilling.setCheckoutSessionMetadata("cs_x", { a: "b" })],
]) {
  test(`Fehlermeldung von ${vorgang} nennt den Vorgang und den HTTP-Status`, async () => {
    await assert.rejects(
      withStripeStub(async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "" }), aufruf),
      { message: `Stripe ${vorgang} fehlgeschlagen: HTTP 503` },
    );
  });
}
