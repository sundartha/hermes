import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

import { postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import {
  OIDC_KAUF_ECHT_GEHEIMNIS,
  STRIPE_REGISTER_SCHLUESSEL,
  STRIPE_ROUTEN_GEHEIMNIS,
  TELNYX_KAUF_ECHT_SCHLUESSEL,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { kaufAufbau } from "../gemeinsam/kauf-zwei-instanzen-aufbau.js";
import { stripeKundeVerarbeitet } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1_000;
const STRIPE_PFAD = "/webhooks/stripe";
const BESTELL_PFAD = "/v2/number_orders";
const ZAHLUNGSABSICHT_PFAD = "/v1/payment_intents";
const ABGESCHLOSSENE_NUMMER = ["active", "failed"];
const NUMMERN_SQL = "SELECT status FROM number WHERE tenant_id = $1 ORDER BY id";
const NEUE_NUMMERN_SQL = "SELECT status FROM number WHERE tenant_id = $1 AND id <> $2 ORDER BY id";
const MANDANT_SQL = "SELECT status FROM tenant WHERE id = $1";
const UMGEBUNG = {
  PAYMENT_ENABLED: "true",
  PROVISIONING_ENABLED: "true",
  PROVISIONING_COUNTRY: "US",
  GEO_ENABLED: "false",
  MAX_NUMBERS_PER_TENANT: "1",
  STRIPE_SECRET_KEY: STRIPE_REGISTER_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  TELNYX_API_KEY: TELNYX_KAUF_ECHT_SCHLUESSEL,
  TELNYX_CONNECTION_ID: "conn_ohne_reservierung",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  OIDC_CLIENT_ID: "ohne-reservierung-client",
  OIDC_CLIENT_SECRET: OIDC_KAUF_ECHT_GEHEIMNIS,
  ...PLAN_PRICE_BOOT_ENV,
};

function fallFuer(zahlungsart) {
  const mandant = `t_ohne_reservierung_${zahlungsart}`;
  return {
    zahlungsart,
    mandant,
    sub: `sub-ohne-reservierung-${zahlungsart}`,
    abo: `sub_ohne_reservierung_${zahlungsart}`,
    kunde: `cus_ohne_reservierung_${zahlungsart}`,
    zahlungsmittel: `pm_ohne_reservierung_${zahlungsart}`,
  };
}

function aboBeiStripe(fall) {
  return {
    id: fall.abo,
    object: "subscription",
    customer: fall.kunde,
    status: "active",
    cancel_at_period_end: false,
    default_payment_method: { id: fall.zahlungsmittel, type: fall.zahlungsart },
    items: { object: "list", data: [{ id: `si_${fall.abo}`, price: { id: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID } }] },
  };
}

function stripeAttrappe(fall) {
  const anfragen = [];
  function stripeAntwort({ req, res, vermerke }) {
    vermerke({ methode: req.method, pfad: req.url });
    anfragen.push({ methode: req.method, pfad: req.url });
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    if (req.url.startsWith(ZAHLUNGSABSICHT_PFAD)) return res.end(JSON.stringify({ id: `pi_${fall.mandant}`, status: "requires_capture" }));
    if (req.url.startsWith("/v1/payment_methods/"))
      return res.end(JSON.stringify({ id: fall.zahlungsmittel, object: "payment_method", type: fall.zahlungsart }));
    if (req.url.startsWith("/v1/subscriptions?"))
      return res.end(JSON.stringify({ object: "list", data: [aboBeiStripe(fall)], has_more: false }));
    if (req.url.startsWith("/v1/subscriptions/")) return res.end(JSON.stringify({ ...aboBeiStripe(fall), latest_invoice: { total: 0 } }));
    res.end("{}");
  }
  return { anfragen, stripeAntwort };
}

const seedeNeukunde = (fall) => async (sql) => {
  await sql(
    `INSERT INTO tenant (id, status, owner_name, first_name, kyc_level, country, stripe_customer_id)
     VALUES ($1, 'suspended', 'Kunde Ohne Reservierung', 'Kunde', 'none', 'US', $2)`,
    [fall.mandant, fall.kunde],
  );
  await sql("INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)", [fall.sub, `${fall.sub}@test.invalid`, fall.mandant]);
};

async function serverSekunden(prozess) {
  const antwort = await abrufMitFrist(`${prozess.localUrl}/healthz`);
  return Math.floor(Date.parse(antwort.headers.get("date")) / MS_JE_SEKUNDE);
}

async function aboMelden(prozess, fall) {
  const zeit = await serverSekunden(prozess);
  const koerper = JSON.stringify({
    id: `evt_${fall.mandant}`,
    type: "customer.subscription.created",
    created: zeit,
    data: { object: { id: fall.abo, status: "active", cancel_at_period_end: false, customer: fall.kunde, metadata: { tenant_ref: fall.mandant } } },
  });
  const mac = createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${koerper}`).digest("hex");
  return abrufMitFrist(`${prozess.localUrl}${STRIPE_PFAD}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": `t=${zeit},v1=${mac}` },
    body: koerper,
  });
}

for (const zahlungsart of ["klarna", "card"]) {
  test(
    `Stripe meldet ein aktives Abo mit Zahlungsart ${zahlungsart}: Kunde aktiv, Nummer aktiv, kein Aufruf an ${ZAHLUNGSABSICHT_PFAD}`,
    { timeout: ZEITGRENZE_MS },
    async (t) => {
      if (!postgresVorhanden()) return;
      const fall = fallFuer(zahlungsart);
      const stripe = stripeAttrappe(fall);
      const { telnyx, sql, aenderungen, a, diagnose } = await kaufAufbau(t, {
        umgebung: UMGEBUNG,
        stripeAntwort: stripe.stripeAntwort,
        mandant: fall.mandant,
        sub: fall.sub,
        seede: seedeNeukunde(fall),
      });

      const antwort = await aboMelden(a, fall);
      assert.equal(antwort.status, HTTP_OK);
      await diagnose(() =>
        warteBis(t, { quellen: [aenderungen, a.ereignisse] }, async () => {
          const nummern = await sql(NUMMERN_SQL, [fall.mandant]);
          return nummern.length > 0 && nummern.every((nummer) => ABGESCHLOSSENE_NUMMER.includes(nummer.status)) && (await stripeKundeVerarbeitet(sql, fall.kunde));
        }),
      );

      assert.deepEqual(await sql(MANDANT_SQL, [fall.mandant]), [{ status: "active" }], "der Kunde ist nach dem Abo aktiv");
      assert.deepEqual(
        await sql(NUMMERN_SQL, [fall.mandant]),
        [{ status: "active" }],
        `ein Kunde mit Zahlungsart ${zahlungsart} bekommt nach dem Abo eine aktive Nummer, ohne Kartenreservierung`,
      );
      const bestellungen = telnyx.requests.filter((anfrage) => anfrage.method === "POST" && anfrage.path === BESTELL_PFAD);
      assert.equal(bestellungen.length, 1, "genau eine Bestellung bei Telnyx");
      assert.deepEqual(
        stripe.anfragen.filter((anfrage) => anfrage.pfad.startsWith(ZAHLUNGSABSICHT_PFAD)),
        [],
        "der Nummernkauf reserviert und bucht nichts über Stripe-Zahlungsabsichten",
      );
    },
  );
}

test(
  "Bestandskunde mit altem Nummernsatz failed aus dem Klarna-Weg: die nächste Stripe-Meldung bringt ihm eine aktive Nummer",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    const fall = { ...fallFuer("klarna"), mandant: "t_bestand_klarna", sub: "sub-bestand-klarna" };
    const alteNummer = `num_alt_${fall.mandant}`;
    const stripe = stripeAttrappe(fall);
    const { telnyx, sql, aenderungen, a, diagnose } = await kaufAufbau(t, {
      umgebung: UMGEBUNG,
      stripeAntwort: stripe.stripeAntwort,
      mandant: fall.mandant,
      sub: fall.sub,
      seede: async (ausfuehren) => {
        await ausfuehren(
          `INSERT INTO tenant (id, status, owner_name, first_name, kyc_level, country, stripe_customer_id,
             stripe_payment_method_id, stripe_payment_method_type)
           VALUES ($1, 'active', 'Kunde Bestand', 'Kunde', 'card', 'US', $2, $3, 'klarna')`,
          [fall.mandant, fall.kunde, fall.zahlungsmittel],
        );
        await ausfuehren("INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)", [fall.sub, `${fall.sub}@test.invalid`, fall.mandant]);
        await ausfuehren("INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, 'telnyx', 'failed', 'US')", [alteNummer, fall.mandant]);
      },
    });

    const antwort = await aboMelden(a, fall);
    assert.equal(antwort.status, HTTP_OK);
    await diagnose(() =>
      warteBis(t, { quellen: [aenderungen, a.ereignisse] }, async () => {
        const neue = await sql(NEUE_NUMMERN_SQL, [fall.mandant, alteNummer]);
        return neue.length > 0 && neue.every((nummer) => ABGESCHLOSSENE_NUMMER.includes(nummer.status));
      }),
    );

    assert.deepEqual(
      await sql(NEUE_NUMMERN_SQL, [fall.mandant, alteNummer]),
      [{ status: "active" }],
      "ein Bestandskunde, den die Kartenreservierung mit Klarna scheitern ließ, bekommt beim nächsten Anstoß eine aktive Nummer",
    );
    const bestellungen = telnyx.requests.filter((anfrage) => anfrage.method === "POST" && anfrage.path === BESTELL_PFAD);
    assert.equal(bestellungen.length, 1, "genau eine Bestellung bei Telnyx");
  },
);
