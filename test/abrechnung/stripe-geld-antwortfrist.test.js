import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { starteHermesMitPglite } from "./server-mit-testdatenbank.js";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { fristSignal } from "../gemeinsam/antwortfrist.mjs";

const STRIPE_BASIS = "https://stripe.geld-frist.invalid";
const TELNYX_BASIS = "https://telnyx.geld-frist.invalid";
const WEBHOOK_PFAD = "/webhooks/stripe";
const NEUE_FRIST_UNTERGRENZE_MS = 30_000;
const LANGE_FRIST_GRENZE_MS = 15_000;
const MS_PER_S = 1000;
const NUMMERN_OBERGRENZE = 100;
const HTTP_OK = 200;
const KARTE = { paymentMethodId: "pm_geld", paymentMethodType: "card" };
const STARTER_PREIS = "price_starter_geld";
const NUMMER_E164 = "+12025550100";
const ABGELAUFEN = "Die Frist ist abgelaufen";
const ZEITGRENZE_MS = 120_000;

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "" });
const { config } = await import("../../src/config.ts");
const store = await import("../../src/store.js");

Object.assign(config.billing, {
  paymentEnabled: true,
  stripeSecretKey: "sk_test_geld_frist",
  stripeApiBase: STRIPE_BASIS,
  stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
  numberSetupFeeCents: 300,
  stripeStarterPriceId: STARTER_PREIS,
});
Object.assign(config.telephony, { telnyxApiKey: "KEYtest-geld-frist", telnyxApiBase: TELNYX_BASIS });
Object.assign(config.provisioning, {
  provisioningEnabled: true,
  maxNumbers: NUMMERN_OBERGRENZE,
  maxNumbersPerTenant: NUMMERN_OBERGRENZE,
  provisioningCountry: "US",
});

const schweigt = (_ziel, init) =>
  new Promise((_erfuellt, abgelehnt) => {
    init.signal.addEventListener("abort", () => abgelehnt(init.signal.reason), { once: true });
  });

const netzfehler = () => Promise.reject(new TypeError("fetch failed"));

const json = (koerper, status = HTTP_OK) => Promise.resolve(Response.json(koerper, { status }));

function pfadVon(ziel) {
  const { pathname } = new URL(ziel);
  return pathname;
}

function telnyxAntwort(ziel, init) {
  const pfad = pfadVon(ziel);
  const methode = init.method ?? "GET";
  if (pfad === "/v2/available_phone_numbers") return json({ data: [{ phone_number: NUMMER_E164 }] });
  if (pfad === "/v2/number_orders") return json({ data: { phone_numbers: [{ phone_number: NUMMER_E164 }] } });
  if (pfad === "/v2/phone_numbers" && methode === "GET") return json({ data: [{ id: "pnum_geld" }] });
  if (pfad === "/v2/phone_numbers/pnum_geld" && methode === "DELETE") return json({});
  return json({}, 404);
}

function aboListe(ziel) {
  const kunde = new URL(ziel).searchParams.get("customer");
  const posten = { object: "list", data: [{ id: "si_geld", price: { id: STARTER_PREIS } }] };
  const abo = { id: "sub_geld", object: "subscription", customer: kunde, status: "active", cancel_at_period_end: false, items: posten };
  return json({ object: "list", data: [abo], has_more: false });
}

const istAboListe = (ziel, init) => pfadVon(ziel) === "/v1/subscriptions" && (init.method ?? "GET") === "GET";

function stripeAntwort(ziel, init) {
  return istAboListe(ziel, init) ? aboListe(ziel) : stripeEinzelAntwort(ziel, init);
}

function stripeEinzelAntwort(ziel, init) {
  const pfad = pfadVon(ziel);
  if (pfad === "/v1/payment_intents") return json({ id: "pi_geld" });
  if (pfad === "/v1/payment_intents/pi_geld/capture") return json({});
  if (pfad === "/v1/payment_intents/pi_geld/cancel") return json({});
  if (pfad === "/v1/customers") return json({ id: "cus_neu_geld" });
  if (pfad === "/v1/checkout/sessions") return json({ id: "cs_geld", url: "https://checkout.stripe.invalid/cs_geld" });
  if (pfad.startsWith("/v1/subscriptions/") && init.method === "GET")
    return json({ id: "sub_geld", status: "active", latest_invoice: { total: 1900 } });
  return json({}, 404);
}

async function mitAussenwelt({ stripe = stripeAntwort, telnyx = telnyxAntwort }, ablauf) {
  const echtesFetch = globalThis.fetch;
  const echteFrist = AbortSignal.timeout;
  const anfragen = [];
  const fristen = [];
  globalThis.fetch = (url, init = {}) => {
    const ziel = String(url);
    const host = URL.canParse(ziel) ? new URL(ziel).host : null;
    const antwort = host === new URL(STRIPE_BASIS).host ? stripe : host === new URL(TELNYX_BASIS).host ? telnyx : null;
    if (!antwort)
      return echtesFetch(url, {
        ...init,
        signal: AbortSignal.any([fristSignal(), ...(init.signal ? [init.signal] : [])]),
      });
    anfragen.push({ methode: init.method ?? "GET", pfad: pfadVon(ziel), init });
    return antwort(ziel, init);
  };
  AbortSignal.timeout = (ms) => {
    if (ms <= LANGE_FRIST_GRENZE_MS) return echteFrist.call(AbortSignal, ms);
    fristen.push(ms);
    const abbruch = new AbortController();
    setImmediate(() => abbruch.abort(new DOMException(ABGELAUFEN, "TimeoutError")));
    return abbruch.signal;
  };
  try {
    return { ergebnis: await ablauf(), anfragen, fristen };
  } finally {
    globalThis.fetch = echtesFetch;
    AbortSignal.timeout = echteFrist;
  }
}

const anStripe = (anfragen) => anfragen.filter(({ pfad }) => pfad.startsWith("/v1/payment_intents"));

const ausfallBei = (pfadEnden, ausfall) => (ziel, init) =>
  init.method === "POST" && pfadEnden.some((ende) => pfadVon(ziel).endsWith(ende))
    ? ausfall(ziel, init)
    : stripeAntwort(ziel, init);
const posts = (anfragen, pfad) => anfragen.filter((a) => a.methode === "POST" && a.pfad === pfad);

const stripeKunde = (tenantId) => `cus_${tenantId}`;

function zahlungsEreignis(tenantId) {
  return JSON.stringify({
    type: "customer.subscription.created",
    data: {
      object: {
        id: "sub_geld",
        customer: stripeKunde(tenantId),
        status: "active",
        metadata: { tenant_ref: tenantId, plan_slug: "starter" },
      },
    },
  });
}

async function zahlungSenden(hermes, tenantId) {
  const rumpf = zahlungsEreignis(tenantId);
  const zeit = Math.floor(Date.now() / MS_PER_S);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  return hermes.anfrage(WEBHOOK_PFAD, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": `t=${zeit},v1=${mac}` },
    body: rumpf,
  });
}

let kundenZaehler = 0;

async function kundeMitKarte() {
  kundenZaehler += 1;
  const tenantId = `t_geld_frist_${kundenZaehler}`;
  store.load().tenants.push({ id: tenantId, status: "suspended", firstName: "Kunde", ownerName: "Kunde Geld" });
  store.setTenantStripe(tenantId, { customerId: stripeKunde(tenantId), ...KARTE });
  store.save();
  await store.drainFlushes();
  return tenantId;
}

const nummerVon = (tenantId) => store.load().numbers.find((nummer) => nummer.tenantId === tenantId);
const AUFTRAG_ENDE = ["done", "failed"];
const auftragVon = (nummer) => store.load().provisioningJobs.find((auftrag) => auftrag.numberId === nummer.id);
const endgueltig = (nummer) => Boolean(nummer && AUFTRAG_ENDE.includes(auftragVon(nummer)?.status));

async function nummerKaufen(t, stripe, telnyx = telnyxAntwort) {
  const hermes = laufendesHermes();
  const tenantId = await kundeMitKarte();
  const lauf = await mitAussenwelt({ stripe, telnyx }, async () => {
    const antwort = await zahlungSenden(hermes, tenantId);
    assert.equal(antwort.status, HTTP_OK);
    await hermes.warteBis(t, () => endgueltig(nummerVon(tenantId)));
    return nummerVon(tenantId);
  });
  return { nummer: lauf.ergebnis, anfragen: lauf.anfragen, fristen: lauf.fristen };
}

test("Geld-Frist: Nummernkauf mit antwortender Gegenseite sendet an Stripe Frist-Signal, Schlüssel und Körper unverändert", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { nummer, anfragen, fristen } = await nummerKaufen(t, stripeAntwort);

  assert.equal(nummer.status, "active");
  assert.deepEqual(
    anStripe(anfragen).map(({ methode, pfad }) => `${methode} ${pfad}`),
    ["POST /v1/payment_intents", "POST /v1/payment_intents/pi_geld/capture"],
  );
  const [halten] = posts(anfragen, "/v1/payment_intents");
  const [einziehen] = posts(anfragen, "/v1/payment_intents/pi_geld/capture");
  for (const { init } of [halten, einziehen]) {
    assert.ok(init.signal instanceof AbortSignal, "Anfrage trägt ein Frist-Signal");
    assert.equal("fristMs" in init, false, "fristMs erreicht fetch nicht");
    assert.equal(init.headers.Authorization, "Bearer sk_test_geld_frist");
    assert.equal(init.headers["Content-Type"], "application/x-www-form-urlencoded");
  }
  assert.equal(halten.init.headers["Idempotency-Key"], `hold_${nummer.id}`);
  const haltung = new URLSearchParams(String(halten.init.body));
  assert.equal(haltung.get("capture_method"), "manual");
  assert.equal(haltung.get("customer"), stripeKunde(nummer.tenantId));
  assert.equal(haltung.get("payment_method"), KARTE.paymentMethodId);
  assert.equal(haltung.get("metadata[tenant_ref]"), nummer.tenantId);
  assert.equal(new URLSearchParams(String(einziehen.init.body)).get("amount_to_capture"), haltung.get("amount"));
  assert.equal(fristen.length, 4, "Haltung, Nummernkauf, Einziehen und ElevenLabs-Registrierung haben je eine Frist");
  assert.ok(fristen.every((ms) => ms >= NEUE_FRIST_UNTERGRENZE_MS), `Fristen ${fristen} liegen unter 30 s`);
});

for (const [name, ausfall, fehlertext] of [
  ["Fristabbruch", schweigt, ABGELAUFEN],
  ["Netzfehler", netzfehler, "fetch failed"],
]) {
  test(`Geld-Frist: ${name} bei der Haltung -> Nummer scheitert, keine Bestellung, keine zweite Haltung`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { nummer, anfragen, fristen } = await nummerKaufen(t, ausfallBei(["/v1/payment_intents"], ausfall));

    assert.equal(nummer.status, "failed");
    assert.equal(nummer.e164 ?? null, null, "keine Nummer freigeschaltet");
    assert.equal(auftragVon(nummer).lastError, fehlertext, "der Auftrag nennt den Fehler der Anfrage");
    assert.equal(posts(anfragen, "/v1/payment_intents").length, 1, "genau eine Haltung");
    assert.equal(posts(anfragen, "/v2/number_orders").length, 0, "keine Nummernbestellung");
    assert.deepEqual(
      anStripe(anfragen).map(({ pfad }) => pfad),
      ["/v1/payment_intents"],
    );
    assert.equal(fristen.length, 1, "die Haltung trägt genau eine Frist");
  });
}

for (const [name, ausfall] of [
  ["Fristabbruch", schweigt],
  ["Netzfehler", netzfehler],
]) {
  test(`Geld-Frist: ${name} beim Einziehen -> Nummer gibt zurück, Haltung wird gelöst, kein zweites Einziehen`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { nummer, anfragen, fristen } = await nummerKaufen(t, ausfallBei(["/capture", "/cancel"], ausfall));

    assert.equal(nummer.status, "released");
    assert.equal(posts(anfragen, "/v1/payment_intents/pi_geld/capture").length, 1, "genau ein Einziehen");
    assert.equal(posts(anfragen, "/v1/payment_intents/pi_geld/cancel").length, 1, "Haltung wird einmal gelöst");
    assert.equal(posts(anfragen, "/v1/payment_intents").length, 1, "genau eine Haltung");
    assert.equal(anfragen.filter(({ methode, pfad }) => methode === "DELETE" && pfad === "/v2/phone_numbers/pnum_geld").length, 1);
    assert.equal(fristen.length, 4, "Haltung, Nummernkauf, Einziehen und Lösen haben je eine Frist");
  });
}
