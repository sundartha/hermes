import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

import { postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import {
  OIDC_KAUF_ECHT_GEHEIMNIS,
  STRIPE_ROUTEN_GEHEIMNIS,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { kaufAufbau } from "../gemeinsam/kauf-zwei-instanzen-aufbau.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { ZUGANGS_KOPF } from "../last/ersatz-starten.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1_000;
const STRIPE_PFAD = "/webhooks/stripe";
const NUMMER_BESTELLEN = Object.freeze({ methode: "POST", pfad: "/v2/number_orders" });
const GESUCHTE_NUMMER = "+12025550101";
const ALTE_GEKAUFTE_NUMMER = "+12025550199";
const ABGESCHLOSSEN = ["active", "failed"];
const NUMMERN_SQL = "SELECT id, status, e164 FROM number WHERE tenant_id = $1 ORDER BY id";
const UMGEBUNG = {
  PAYMENT_ENABLED: "true",
  PROVISIONING_ENABLED: "true",
  PROVISIONING_COUNTRY: "US",
  GEO_ENABLED: "false",
  MAX_NUMBERS_PER_TENANT: "1",
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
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

const antwortet = (nachbau, pfad, inhalt) =>
  nachbau.bestelle({ methode: "GET", pfad, status: HTTP_OK, inhalt: JSON.stringify(inhalt), anzahl: "alle" });

async function nachbauMitZahlendemKunden(t, fall) {
  const zahlungsmittel = { id: `pm_${fall.mandant}`, object: "payment_method", type: "card" };
  const abo = {
    id: fall.abo,
    object: "subscription",
    customer: fall.kunde,
    status: "active",
    cancel_at_period_end: false,
    default_payment_method: zahlungsmittel,
    items: { object: "list", data: [{ id: `si_${fall.abo}`, price: { id: PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID } }] },
  };
  const nachbau = await starteNachbau(t);
  await antwortet(nachbau, "/v1/payment_methods/{payment_method}", zahlungsmittel);
  await antwortet(nachbau, "/v1/subscriptions", { object: "list", data: [abo], has_more: false });
  await antwortet(nachbau, "/v1/subscriptions/{subscription_exposed_id}", { ...abo, latest_invoice: { total: 0 } });
  await antwortet(nachbau, "/v2/available_phone_numbers", { data: [{ phone_number: GESUCHTE_NUMMER }] });
  return nachbau;
}

async function frueherGekauft(nachbau, kundenreferenz) {
  const antwort = await nachbau.hole(NUMMER_BESTELLEN.pfad, {
    method: NUMMER_BESTELLEN.methode,
    headers: { "content-type": "application/json", ...ZUGANGS_KOPF },
    body: JSON.stringify({ phone_numbers: [{ phone_number: ALTE_GEKAUFTE_NUMMER }], customer_reference: kundenreferenz }),
  });
  assert.equal((await antwort.json()).data?.status, "success", "die frühere Bestellung steht erfolgreich beim Nachbau");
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

async function kundenreferenzenSeit(nachbau, fruehere) {
  const neue = (await nachbau.anfragen(NUMMER_BESTELLEN)).slice(fruehere.length);
  return neue.map((anfrage) => JSON.parse(anfrage.inhalt).customer_reference);
}

test(
  "Rückkehrer nach Beendet: neues Abo bringt eine neue Nummer mit neuer Kundenreferenz, die erfolgreiche Bestellung der alten Nummer wird nicht übernommen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    const fall = fallFuer("t_rueckkehrer_referenz");
    const nachbau = await nachbauMitZahlendemKunden(t, fall);
    await frueherGekauft(nachbau, `hermes-${fall.alteNummer}`);
    const fruehere = await nachbau.anfragen(NUMMER_BESTELLEN);
    const { sql, aenderungen, a, diagnose } = await kaufAufbau(t, {
      umgebung: UMGEBUNG,
      nachbau,
      mandant: fall.mandant,
      sub: fall.sub,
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
      await kundenreferenzenSeit(nachbau, fruehere),
      [`hermes-${neue[0].id}`],
      "genau eine Bestellung, mit der Kundenreferenz der neuen Nummer",
    );
  },
);

test(
  "Nummer bleibt provisioning, ihr Auftrag ist nicht mehr queued: der Stundenabgleich nimmt sie wieder auf und übernimmt die Bestellung über die Kundenreferenz",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    const fall = fallFuer("t_haengt_referenz");
    const haengend = `num_haengt_${fall.mandant}`;
    const nachbau = await nachbauMitZahlendemKunden(t, fall);
    await frueherGekauft(nachbau, `hermes-${haengend}`);
    const fruehere = await nachbau.anfragen(NUMMER_BESTELLEN);
    const { sql, aenderungen, a, b, diagnose } = await kaufAufbau(t, {
      umgebung: UMGEBUNG,
      nachbau,
      mandant: fall.mandant,
      sub: fall.sub,
      seede: async (ausfuehren) => {
        await ausfuehren(
          `INSERT INTO tenant (id, status, owner_name, first_name, kyc_level, country, stripe_customer_id,
             stripe_payment_method_id, stripe_payment_method_type, abo_zustand)
           VALUES ($1, 'active', 'Kunde Haengt', 'Kunde', 'card', 'US', $2, $3, 'card', 'aktiv')`,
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

    await a.hintergrund.starte("abgleich");
    await diagnose(() =>
      warteBis(t, { quellen: [aenderungen, a.ereignisse, b.ereignisse] }, async () =>
        (await sql(NUMMERN_SQL, [fall.mandant])).every((nummer) => ABGESCHLOSSEN.includes(nummer.status)),
      ),
    );

    assert.deepEqual(
      await sql(NUMMERN_SQL, [fall.mandant]),
      [{ id: haengend, status: "active", e164: ALTE_GEKAUFTE_NUMMER }],
      "die hängende Nummer übernimmt die erfolgreiche Bestellung ihrer Kundenreferenz",
    );
    assert.deepEqual(await kundenreferenzenSeit(nachbau, fruehere), [], "Hermes bestellt nicht neu, wenn die Bestellung der Kundenreferenz erfolgreich ist");
  },
);
