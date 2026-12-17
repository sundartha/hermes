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
import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1_000;
const STRIPE_PFAD = "/webhooks/stripe";
const BESTELL_PFAD = "/v2/number_orders";
const GESUCHTE_NUMMER = "+12025550101";
const ALTE_GEKAUFTE_NUMMER = "+12025550199";
const ABGESCHLOSSEN = ["active", "failed"];
const NUMMERN_SQL = "SELECT id, status, e164 FROM number WHERE tenant_id = $1 ORDER BY id";
const SPUR = /stripe_webhook_activate [^\n]*provision=(\w+)/;
const UMGEBUNG = {
  PAYMENT_ENABLED: "true",
  PROVISIONING_ENABLED: "true",
  PROVISIONING_COUNTRY: "US",
  GEO_ENABLED: "false",
  MAX_NUMBERS: "10",
  MAX_NUMBERS_PER_TENANT: "1",
  STRIPE_SECRET_KEY: STRIPE_REGISTER_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  TELNYX_API_KEY: TELNYX_KAUF_ECHT_SCHLUESSEL,
  TELNYX_CONNECTION_ID: "conn_kundenreferenz",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  OIDC_CLIENT_ID: "kundenreferenz-client",
  OIDC_CLIENT_SECRET: OIDC_KAUF_ECHT_GEHEIMNIS,
  ...PLAN_PRICE_BOOT_ENV,
};

function fallFuer(mandant) {
  return {
    mandant,
    sub: `sub-${mandant}`,
    abo: `sub_abo_${mandant}`,
    kunde: `cus_${mandant}`,
    alteNummer: `num_alt_${mandant}`,
  };
}

function stripeAttrappe(fall) {
  const abo = {
    id: fall.abo,
    object: "subscription",
    customer: fall.kunde,
    status: "active",
    cancel_at_period_end: false,
    default_payment_method: { id: `pm_${fall.mandant}`, type: "card" },
    items: { object: "list", data: [{ id: `si_${fall.abo}`, price: { id: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID } }] },
  };
  return function stripeAntwort({ req, res, vermerke }) {
    vermerke({ methode: req.method, pfad: req.url });
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    if (req.url.startsWith("/v1/payment_methods/"))
      return res.end(JSON.stringify({ id: `pm_${fall.mandant}`, object: "payment_method", type: "card" }));
    if (req.url.startsWith("/v1/subscriptions?")) return res.end(JSON.stringify({ object: "list", data: [abo], has_more: false }));
    if (req.url.startsWith("/v1/subscriptions/")) return res.end(JSON.stringify({ ...abo, latest_invoice: { total: 0 } }));
    res.end("{}");
  };
}

async function aboMelden(prozess, fall) {
  const antwort = await abrufMitFrist(`${prozess.localUrl}/healthz`);
  const zeit = Math.floor(Date.parse(antwort.headers.get("date")) / MS_JE_SEKUNDE);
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

const bestellungen = (telnyx) =>
  telnyx.requests.filter((anfrage) => anfrage.method === "POST" && anfrage.path === BESTELL_PFAD).map((anfrage) => JSON.parse(anfrage.body));

test(
  "Rückkehrer nach Beendet: neues Abo bringt eine neue Nummer mit neuer Kundenreferenz, die erfolgreiche Bestellung der alten Nummer wird nicht übernommen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    const fall = fallFuer("t_rueckkehrer_referenz");
    const { telnyx, sql, aenderungen, a, diagnose } = await kaufAufbau(t, {
      umgebung: UMGEBUNG,
      stripeAntwort: stripeAttrappe(fall),
      mandant: fall.mandant,
      sub: fall.sub,
      telnyxBestellungen: [{ referenz: `hermes-${fall.alteNummer}`, status: "success", e164: ALTE_GEKAUFTE_NUMMER }],
      seede: async (ausfuehren) => {
        await ausfuehren(
          `INSERT INTO tenant (id, status, owner_name, first_name, kyc_level, country, stripe_customer_id, abo_zustand)
           VALUES ($1, 'suspended', 'Kunde Rueckkehr', 'Kunde', 'none', 'US', $2, 'beendet')`,
          [fall.mandant, fall.kunde],
        );
        await ausfuehren("INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)", [fall.sub, `${fall.sub}@test.invalid`, fall.mandant]);
        await ausfuehren("INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, 'telnyx', 'released', 'US')", [fall.alteNummer, fall.mandant]);
      },
    });

    assert.equal((await aboMelden(a, fall)).status, HTTP_OK);
    await diagnose(() =>
      warteBis(t, { quellen: [aenderungen, a.ereignisse] }, async () => {
        const neue = (await sql(NUMMERN_SQL, [fall.mandant])).filter((nummer) => nummer.id !== fall.alteNummer);
        return neue.length > 0 && neue.every((nummer) => ABGESCHLOSSEN.includes(nummer.status));
      }),
    );

    const neue = (await sql(NUMMERN_SQL, [fall.mandant])).filter((nummer) => nummer.id !== fall.alteNummer);
    assert.equal(neue.length, 1);
    assert.deepEqual(
      neue.map(({ status, e164 }) => ({ status, e164 })),
      [{ status: "active", e164: GESUCHTE_NUMMER }],
      "der Rückkehrer bekommt eine neu gekaufte Nummer, nicht die Nummer aus der Bestellung der alten Kundenreferenz",
    );
    assert.deepEqual(
      bestellungen(telnyx).map((koerper) => koerper.customer_reference),
      [`hermes-${neue[0].id}`],
      "genau eine Bestellung, mit der Kundenreferenz der neuen Nummer",
    );
  },
);

test(
  "Nummer bleibt provisioning, ihr Auftrag ist nicht mehr queued: die nächste Stripe-Meldung nimmt sie wieder auf und übernimmt die Bestellung über die Kundenreferenz",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    const fall = fallFuer("t_haengt_referenz");
    const haengend = `num_haengt_${fall.mandant}`;
    const { telnyx, sql, aenderungen, a, diagnose } = await kaufAufbau(t, {
      umgebung: UMGEBUNG,
      stripeAntwort: stripeAttrappe(fall),
      mandant: fall.mandant,
      sub: fall.sub,
      telnyxBestellungen: [{ referenz: `hermes-${haengend}`, status: "success", e164: ALTE_GEKAUFTE_NUMMER }],
      seede: async (ausfuehren) => {
        await ausfuehren(
          `INSERT INTO tenant (id, status, owner_name, first_name, kyc_level, country, stripe_customer_id,
             stripe_payment_method_id, stripe_payment_method_type)
           VALUES ($1, 'active', 'Kunde Haengt', 'Kunde', 'card', 'US', $2, $3, 'card')`,
          [fall.mandant, fall.kunde, `pm_${fall.mandant}`],
        );
        await ausfuehren("INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)", [fall.sub, `${fall.sub}@test.invalid`, fall.mandant]);
        await ausfuehren("INSERT INTO number (id, tenant_id, provider, status, country) VALUES ($1, $2, 'telnyx', 'provisioning', 'US')", [haengend, fall.mandant]);
        await ausfuehren(
          `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, last_error)
           VALUES ($1, $2, $3, 'provision_number', 'failed', $4, 1, 'Antwort verloren')`,
          [`job_${haengend}`, fall.mandant, haengend, `provision_${haengend}`],
        );
      },
    });

    assert.equal((await aboMelden(a, fall)).status, HTTP_OK);
    await diagnose(() => warteBis(t, { quellen: [aenderungen, a.ereignisse] }, () => SPUR.test(a.stdout)));
    assert.equal(a.stdout.match(SPUR)[1], "redrive", "die Stripe-Meldung nimmt die hängende Nummer wieder auf");
    await diagnose(() =>
      warteBis(t, { quellen: [aenderungen, a.ereignisse] }, async () =>
        (await sql(NUMMERN_SQL, [fall.mandant])).every((nummer) => ABGESCHLOSSEN.includes(nummer.status)),
      ),
    );

    assert.deepEqual(
      await sql(NUMMERN_SQL, [fall.mandant]),
      [{ id: haengend, status: "active", e164: ALTE_GEKAUFTE_NUMMER }],
      "die hängende Nummer übernimmt die erfolgreiche Bestellung ihrer Kundenreferenz",
    );
    assert.deepEqual(bestellungen(telnyx), [], "Hermes bestellt nicht neu, wenn die Bestellung der Kundenreferenz erfolgreich ist");
  },
);
