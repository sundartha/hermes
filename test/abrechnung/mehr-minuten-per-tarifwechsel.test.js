import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { once } from "node:events";
import { mcpPost, toolCall, readToolResult, startIdp } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STRIPE_ROUTEN_GEHEIMNIS, STRIPE_LESEN_SCHLUESSEL, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { stripeKundeVerarbeitet } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { HTTP_OK, HTTP_PAYMENT_REQUIRED, ZIEL, aufbau, mitServer, rufe } from "../helpers/ausgehende-sperren.js";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { SESSION_COOKIE_NAME, signValue } from "../../src/kundenkonto/web-auth.js";

const NAME = "tarif";
const TENANT = `t-${NAME}`;
const LOGIN_SUB = `sub-${NAME}`;
const KONTO_MAIL = "kunde@tarifwechsel.invalid";
const STRIPE_KUNDE = "cus_tarifwechsel";
const ABO = "sub_tarifwechsel";
const STARTER_PREIS = "price_starter_tarifwechsel";
const BUSINESS_PREIS = "price_business_tarifwechsel";
const STARTER_MINUTEN = 30;
const BUSINESS_MINUTEN = 120;
const MS_PER_S = 1000;
const ZEITGRENZE_MS = 120_000;
const TAG_S = 86_400;
const PERIODE_BEGANN_VOR_TAGEN = 5;
const PERIODE_ENDET_IN_TAGEN = 25;
const VERBRAUCH_VOR_TAGEN = 1;
const SITZUNG_DAUER_S = 3600;

const NEUER_MINUTEN_TEXT =
  "The call minutes included in your plan are used up. No call was placed. For more minutes right away, " +
  "upgrade your plan under “Your subscription” in the Hermes dashboard.";
const ALTER_SATZ = "More minutes become available when the next billing period starts.";

const NUTZUNG_SQL = `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at, stripe_meter_sent)
  VALUES ($1, $2, NULL, $3, $4, 0, $5, false)`;
const KONTO_SQL = "INSERT INTO account (sub, tenant_id, email, role) VALUES ($1, $2, $3, 'member')";
const SITZUNG_SQL = `INSERT INTO session (id, sub, tenant_id, expires_at)
  VALUES ($1, $2, $3, now() + ($4 || ' seconds')::interval)`;

function stripeAbo({ preis, periodenbeginn, periodenende, ausstehenderPreis = null }) {
  return {
    id: ABO,
    object: "subscription",
    customer: STRIPE_KUNDE,
    status: "active",
    cancel_at_period_end: false,
    cancel_at: null,
    default_payment_method: null,
    latest_invoice: { total: 0 },
    pending_update: ausstehenderPreis
      ? { subscription_items: [{ id: `si_${ABO}`, price: { id: ausstehenderPreis } }] }
      : null,
    items: {
      object: "list",
      data: [{ id: `si_${ABO}`, price: { id: preis }, current_period_start: periodenbeginn, current_period_end: periodenende }],
    },
  };
}

async function starteStripeAttrappe() {
  const stand = { abo: null };
  const server = http.createServer((anfrage, antwort) => {
    const adresse = new URL(anfrage.url, "http://stripe.invalid");
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    if (adresse.pathname === "/v1/subscriptions" && adresse.searchParams.get("customer") === STRIPE_KUNDE)
      return antwort.end(JSON.stringify({ object: "list", data: stand.abo ? [stand.abo] : [], has_more: false }));
    if (adresse.pathname === `/v1/subscriptions/${ABO}` && stand.abo) return antwort.end(JSON.stringify(stand.abo));
    return antwort.end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    liefere: (abo) => {
      stand.abo = abo;
    },
    url: `http://127.0.0.1:${server.address().port}`,
    schliessen: () => new Promise((zu) => server.close(zu)),
  };
}

async function serverSekunden(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/healthz`);
  return Math.floor(Date.parse(antwort.headers.get("date")) / MS_PER_S);
}

async function meldeAboGeaendert(t, srv) {
  const zeit = await serverSekunden(srv);
  const rumpf = JSON.stringify({
    id: `evt_tarifwechsel_${crypto.randomUUID()}`,
    type: "customer.subscription.updated",
    created: zeit,
    data: { object: { id: ABO, object: "subscription", customer: STRIPE_KUNDE, status: "active" } },
  });
  const pruefsumme = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const eingang = await abrufMitFrist(`${srv.localUrl}/webhooks/stripe`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": `t=${zeit},v1=${pruefsumme}` },
    body: rumpf,
  });
  assert.equal(eingang.status, HTTP_OK, "die signierte Stripe-Meldung wird angenommen");
  await srv.warteBis(t, () => stripeKundeVerarbeitet(srv.sql, STRIPE_KUNDE));
}

async function starterMitAufgebrauchtenMinuten(t, srv, stripe) {
  const jetzt = await serverSekunden(srv);
  const periode = {
    periodenbeginn: jetzt - PERIODE_BEGANN_VOR_TAGEN * TAG_S,
    periodenende: jetzt + PERIODE_ENDET_IN_TAGEN * TAG_S,
  };
  const verbrauchtAm = new Date((jetzt - VERBRAUCH_VOR_TAGEN * TAG_S) * MS_PER_S).toISOString();
  await srv.sql(NUTZUNG_SQL, [`ue_${NAME}`, TENANT, USAGE_EVENT_KIND.VOICE_MINUTE, STARTER_MINUTEN, verbrauchtAm]);
  stripe.liefere(stripeAbo({ preis: STARTER_PREIS, ...periode }));
  await meldeAboGeaendert(t, srv);
  return periode;
}

async function kontingentDesKunden(srv) {
  const sitzung = crypto.randomUUID();
  await srv.sql(KONTO_SQL, [LOGIN_SUB, TENANT, KONTO_MAIL]);
  await srv.sql(SITZUNG_SQL, [sitzung, LOGIN_SUB, TENANT, String(SITZUNG_DAUER_S)]);
  const cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(sitzung, WEB_SITZUNGS_GEHEIMNIS))}`;
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/self-service/state`, { headers: { Cookie: cookie } });
  const koerper = await antwort.json();
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(koerper));
  return koerper.quota;
}

async function placeCall(srv, idp) {
  const token = await idp.sign({ sub: LOGIN_SUB });
  const argumente = { to: ZIEL, objective: "Termin", opening_sentence: "Here's what I'm calling about: Termin.", language: "en" };
  return readToolResult(await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("place_call", argumente)));
}

async function mitHermes(lauf) {
  const stripe = await starteStripeAttrappe();
  const idp = await startIdp();
  const env = {
    SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
    SELF_SERVICE_ENABLED: "true",
    PAYMENT_ENABLED: "true",
    STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
    STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
    STRIPE_API_BASE: stripe.url,
    STRIPE_STARTER_PRICE_ID: STARTER_PREIS,
    STRIPE_BUSINESS_PRICE_ID: BUSINESS_PREIS,
    NUMBER_SETUP_FEE_CENTS: "500",
    MCP_AUTH: "oauth",
    OAUTH_ISSUER_URL: idp.issuer,
  };
  const seed = aufbau([{ name: NAME, tenant: { stripeCustomerId: STRIPE_KUNDE, stripeSubscriptionId: ABO } }]);
  try {
    await mitServer({ seed, env }, (srv) => lauf({ srv, stripe, idp }));
  } finally {
    await idp.close();
    await stripe.schliessen();
  }
}

test("Kriterium 15: aufgebrauchtes Kontingent -> place_call nennt den Tarifwechsel unter „Your subscription“, nicht die nächste Periode", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(async ({ srv, stripe, idp }) => {
    await starterMitAufgebrauchtenMinuten(t, srv, stripe);
    const ergebnis = await placeCall(srv, idp);
    assert.equal(ergebnis.isError, true, `aufgebrauchte Minuten lehnen place_call ab: ${JSON.stringify(ergebnis)}`);
    const text = ergebnis.content.map((teil) => teil.text).join("\n");
    assert.equal(
      text,
      NEUER_MINUTEN_TEXT,
      "die Ablehnung wegen aufgebrauchter Minuten nennt den sofortigen Tarifwechsel unter „Your subscription“",
    );
    assert.ok(!text.includes(ALTER_SATZ), "der Satz zur nächsten Abrechnungsperiode kommt nicht mehr vor");
    const rest = await rufe(srv, NAME);
    assert.equal(rest.status, HTTP_PAYMENT_REQUIRED, JSON.stringify(rest.body));
    assert.equal(rest.body.reason, "minutes");
    assert.ok(!JSON.stringify(rest.body).includes(ALTER_SATZ), "auch die REST-Antwort enthält den alten Satz nicht");
  });
});

test("Tarifwechsel im Portal: Starter-Kunde mit aufgebrauchten Minuten bekommt nach der Stripe-Meldung mit Business-Preis sofort die Business-Minuten", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(async ({ srv, stripe }) => {
    const periode = await starterMitAufgebrauchtenMinuten(t, srv, stripe);
    assert.equal((await rufe(srv, NAME)).body.reason, "minutes", "vor dem Wechsel sind die Starter-Minuten aufgebraucht");

    stripe.liefere(stripeAbo({ preis: BUSINESS_PREIS, ...periode }));
    await meldeAboGeaendert(t, srv);

    const danach = await rufe(srv, NAME);
    assert.notEqual(danach.status, HTTP_PAYMENT_REQUIRED, `nach dem Wechsel nicht mehr wegen Minuten abgelehnt: ${JSON.stringify(danach.body)}`);
    assert.notEqual(danach.body.reason, "minutes");
    const kontingent = await kontingentDesKunden(srv);
    assert.equal(kontingent.includedMinutes, BUSINESS_MINUTEN, "das Kontingent folgt dem Business-Tarif");
    assert.equal(kontingent.remainingMinutes, BUSINESS_MINUTEN - STARTER_MINUTEN, "Restminuten sind Business-Minuten minus verbrauchte");
  });
});

test("Tarifwechsel im Portal mit gescheiterter Nachzahlung: Stripe meldet Starter-Preis und pending_update -> weiter Starter, weiter minutes", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(async ({ srv, stripe }) => {
    const periode = await starterMitAufgebrauchtenMinuten(t, srv, stripe);

    stripe.liefere(stripeAbo({ preis: STARTER_PREIS, ausstehenderPreis: BUSINESS_PREIS, ...periode }));
    await meldeAboGeaendert(t, srv);

    const danach = await rufe(srv, NAME);
    assert.equal(danach.status, HTTP_PAYMENT_REQUIRED, JSON.stringify(danach.body));
    assert.equal(danach.body.reason, "minutes", "die ausstehende Änderung gibt keine Business-Minuten frei");
    const kontingent = await kontingentDesKunden(srv);
    assert.equal(kontingent.includedMinutes, STARTER_MINUTEN, "das Kontingent bleibt beim Starter-Tarif");
    assert.equal(kontingent.remainingMinutes, 0, "keine Restminuten");
  });
});
