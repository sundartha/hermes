import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { once } from "node:events";
import { seedState, mcpPost, toolCall, readToolResult } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stripeKundeVerarbeitet } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { STRIPE_ROUTEN_GEHEIMNIS, STRIPE_SPERRE_ABO_SCHLUESSEL, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { HTTP_FORBIDDEN, HTTP_OK, BASIS_ENV, ZIEL, aufbau, mitServer, rufe, anrufeVon } from "../helpers/ausgehende-sperren.js";

const MS_PER_S = 1000;
const ZEITGRENZE_MS = 120_000;
const STARTER_PREIS = "price_starter_sperre_abo";
const BUSINESS_PREIS = "price_business_sperre_abo";
const STRIPE_KUNDE = "cus_sperre_abo";
const ABO = "sub_sperre_abo";
const PERIODENBEGINN = 1767225600;
const PERIODENENDE = 1769904000;
const KOPIE_SPALTE_SQL = "SELECT 1 FROM information_schema.columns WHERE table_name = 'tenant' AND column_name = 'abo_zustand'";
const KOPIE_SETZEN_SQL = "UPDATE tenant SET abo_zustand = $2 WHERE id = $1";
const KOPIE_LESEN_SQL = "SELECT abo_zustand FROM tenant WHERE id = $1";
const ABGELEHNT_WEGEN_ABO = /place_call_denied[^\n]*grund=abo/;

async function kopieSetzen(srv, tenantId, zustand) {
  const { rows } = await srv.sql(KOPIE_SPALTE_SQL);
  assert.equal(rows.length, 1, "die Spalte abo_zustand trägt die Kopie des Kundenzustands");
  await srv.sql(KOPIE_SETZEN_SQL, [tenantId, zustand]);
}

async function kopieLesen(srv, tenantId) {
  const { rows } = await srv.sql(KOPIE_LESEN_SQL, [tenantId]);
  return rows[0].abo_zustand;
}

function abgelehntWegenAbo(antwort, fall) {
  assert.equal(antwort.status, HTTP_FORBIDDEN, `${fall}: ${JSON.stringify(antwort.body)}`);
  assert.equal(antwort.body.reason, "abo", `${fall}: Grund abo`);
}

test("Kriterium 8: Kopie zahlung_offen oder beendet lehnt den Anruf mit Grund abo ab, auch mit Profil unrestricted oder eingetragener Nummer", async () => {
  const faelle = [
    { name: "offen", zustand: "zahlung_offen" },
    { name: "beendet", zustand: "beendet" },
    { name: "offenfrei", zustand: "zahlung_offen" },
    { name: "beendetfrei", zustand: "beendet" },
    { name: "offennummer", zustand: "zahlung_offen" },
  ];
  const profile = {
    offenfrei: { unrestricted: true },
    beendetfrei: { unrestricted: true },
    offennummer: { allowedNumbers: [ZIEL] },
  };
  await mitServer({ seed: aufbau(faelle.map(({ name }) => ({ name })), { profile }) }, async (srv) => {
    for (const { name, zustand } of faelle) {
      await kopieSetzen(srv, `t-${name}`, zustand);
      abgelehntWegenAbo(await rufe(srv, name), `${name} mit Kopie ${zustand}`);
      assert.deepEqual(await anrufeVon(srv, name), [], `${name}: kein Anruf entsteht`);
    }
  });
});

test("Kriterium 8: place_call über MCP lehnt bei Kopie zahlung_offen ab, kein Anruf entsteht", async () => {
  const env = { ...BASIS_ENV, ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]), MULTI_TENANT: "false" };
  const seed = seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }] });
  const srv = await starteHermesAufTestdatenbank({ env, seed });
  try {
    await kopieSetzen(srv, BOOTSTRAP_TENANT_ID, "zahlung_offen");
    const ergebnis = await readToolResult(
      await mcpPost(
        `${srv.localUrl}/mcp`,
        null,
        toolCall("place_call", { to: ZIEL, objective: "Termin", opening_sentence: "Es geht um Folgendes: Termin.", language: "de" }),
      ),
    );
    assert.equal(ergebnis.isError, true, `place_call wird abgelehnt: ${JSON.stringify(ergebnis)}`);
    assert.match(srv.stdout, ABGELEHNT_WEGEN_ABO);
    assert.deepEqual((await srv.leseSpeicher()).calls, []);
  } finally {
    await srv.stop();
  }
});

function aktivesAbo() {
  return {
    id: ABO,
    object: "subscription",
    customer: STRIPE_KUNDE,
    status: "active",
    cancel_at_period_end: false,
    cancel_at: null,
    default_payment_method: null,
    latest_invoice: { total: 0 },
    items: {
      object: "list",
      data: [{ id: `si_${ABO}`, price: { id: STARTER_PREIS }, current_period_start: PERIODENBEGINN, current_period_end: PERIODENENDE }],
    },
  };
}

async function starteStripeAttrappe() {
  const server = http.createServer((anfrage, antwort) => {
    const adresse = new URL(anfrage.url, "http://stripe.invalid");
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    if (adresse.pathname === "/v1/subscriptions" && adresse.searchParams.get("customer") === STRIPE_KUNDE)
      return antwort.end(JSON.stringify({ object: "list", data: [aktivesAbo()], has_more: false }));
    if (adresse.pathname === `/v1/subscriptions/${ABO}`) return antwort.end(JSON.stringify(aktivesAbo()));
    return antwort.end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    schliessen: () => new Promise((zu) => server.close(zu)),
  };
}

async function serverSekunden(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/healthz`);
  return Math.floor(Date.parse(antwort.headers.get("date")) / MS_PER_S);
}

function signiert(meldung, zeit) {
  const rumpf = JSON.stringify(meldung);
  const pruefsumme = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  return { rumpf, signatur: `t=${zeit},v1=${pruefsumme}` };
}

test("Kriterium 8: nach einer weiteren Meldung ist die Kopie wieder aktiv und der Anruf wird angenommen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const stripe = await starteStripeAttrappe();
  const env = {
    SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
    PAYMENT_ENABLED: "true",
    STRIPE_SECRET_KEY: STRIPE_SPERRE_ABO_SCHLUESSEL,
    STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
    STRIPE_API_BASE: stripe.url,
    STRIPE_STARTER_PRICE_ID: STARTER_PREIS,
    STRIPE_BUSINESS_PRICE_ID: BUSINESS_PREIS,
    NUMBER_SETUP_FEE_CENTS: "500",
  };
  const seed = aufbau([{ name: "zurueck", tenant: { stripeCustomerId: STRIPE_KUNDE, stripeSubscriptionId: ABO, stripePlanSlug: "starter" } }]);
  try {
    await mitServer({ seed, env }, async (srv) => {
      await kopieSetzen(srv, "t-zurueck", "zahlung_offen");
      abgelehntWegenAbo(await rufe(srv, "zurueck"), "vor der Meldung");

      const zeit = await serverSekunden(srv);
      const { rumpf, signatur } = signiert(
        {
          id: `evt_sperre_abo_${crypto.randomUUID()}`,
          type: "invoice.paid",
          created: zeit,
          data: { object: { object: "invoice", customer: STRIPE_KUNDE, subscription: ABO } },
        },
        zeit,
      );
      const eingang = await abrufMitFrist(`${srv.localUrl}/webhooks/stripe`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "stripe-signature": signatur },
        body: rumpf,
      });
      assert.equal(eingang.status, HTTP_OK, "die Meldung wird angenommen");
      await srv.warteBis(t, () => stripeKundeVerarbeitet(srv.sql, STRIPE_KUNDE));
      assert.equal(await kopieLesen(srv, "t-zurueck"), "aktiv", "die Kopie ist nach der Meldung wieder aktiv");
      const danach = await rufe(srv, "zurueck");
      assert.equal(danach.status, HTTP_OK, `nach der Meldung wird der Anruf angenommen: ${JSON.stringify(danach.body)}`);
      assert.deepEqual((await anrufeVon(srv, "zurueck")).map(({ id }) => id), [danach.body.callId], "genau dieser eine Anruf ist entstanden, der abgelehnte nicht");
    });
  } finally {
    await stripe.schliessen();
  }
});
