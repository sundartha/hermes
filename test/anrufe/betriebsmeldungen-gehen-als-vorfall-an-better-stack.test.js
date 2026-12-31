import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { mock, test } from "node:test";

import { sendBootstrapAlertSms, sendeVorfall } from "../../src/anrufe/eingang.ts";
import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { STRIPE_ALARM_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { stripeRouteMitVerarbeitung } from "../gemeinsam/stripe-route-mit-verarbeitung.js";
import { makePgTestStore } from "../pg-helpers.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { stripeAboAttrappe } from "../helpers/stripe-abo-attrappe.js";

const FRIST = { timeout: 5000 };
const GEHEIMER_PFAD = "geheimer-eingang-q7x9";
const KUNDE = "cus_vorfall1";
const STARTER_PREIS = "price_starter_vorfall";
const STRIPE_KONFIG = {
  stripeStarterPriceId: STARTER_PREIS,
  stripeBusinessPriceId: "price_business_vorfall",
  minutenJeTarif: KONTINGENT_JE_TARIF,
};
const MELDEZEILE_VOR_MANDANT = "[Hermes] Aktivierung wartet auf Provisioning: tenant=";
const MELDEZEILE_NACH_MANDANT = " provision=withheld:tenant_cap";
const VORFALL = { anlass: "stripe-money-event", schluessel: "stripe-money-event:direkt", status: "alert", meldezeile: "[Hermes] Störung" };
const MANDANT_SQL = `INSERT INTO tenant (id, status, owner_name, first_name, stripe_customer_id)
  VALUES ($1, 'suspended', 'Kunde Vorfall', 'Kunde', $2) ON CONFLICT (id) DO NOTHING`;

const speicher = await makePgTestStore();

const aktivesAbo = () => ({
  id: "sub_vorfall1",
  object: "subscription",
  customer: KUNDE,
  status: "active",
  cancel_at_period_end: false,
  items: { object: "list", data: [{ id: "si_vorfall1", price: { id: STARTER_PREIS } }] },
});

const stripeBilling = stripeAboAttrappe(() => [aktivesAbo()]);

const kundeVon = (mandant) => `${KUNDE}_${mandant}`;

async function mandantMitAbo(mandant) {
  const { store, db } = speicher;
  await db.query(MANDANT_SQL, [mandant, kundeVon(mandant)]);
  await store.ensureTenant(mandant);
  return store;
}

async function melde({ adresse, mandant = "t_vorfall1" }) {
  const store = await mandantMitAbo(mandant);
  const abo = { id: `sub_vorfall_${randomUUID()}`, object: "subscription", status: "active", customer: kundeVon(mandant) };
  const ereignis = {
    id: `evt_vorfall_${randomUUID()}`,
    type: "customer.subscription.updated",
    data: { object: { ...abo, metadata: { tenant_ref: mandant, plan_slug: "starter" } } },
  };
  const rumpf = JSON.stringify(ereignis);
  const zeit = Math.floor(Date.now() / 1000);
  const mac = createHmac("sha256", STRIPE_ALARM_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const { route } = stripeRouteMitVerarbeitung({
    mandantFuerStripeKunde: (kunde) => store.findTenantByCustomer(kunde),
    sendeAlarm: sendBootstrapAlertSms,
    config: withConfigNamespaces({ paymentEnabled: true, stripeWebhookSecret: STRIPE_ALARM_GEHEIMNIS, betterstackAlertUrl: adresse, ...STRIPE_KONFIG }),
    store,
    audit: () => {},
    accounts: { setStatus: async () => {} },
    sessions: { invalidateByTenant: async () => {} },
    billing: stripeBilling,
    provision: async () => ({ ok: false, fehler: "tenant_cap" }),
  });
  const antwort = { status: () => antwort, json: () => antwort };
  await route({ rawBody: Buffer.from(rumpf), headers: { "stripe-signature": `t=${zeit},v1=${mac}` } }, antwort);
}

function kurzHashVon(text) {
  const pruefsumme = createHash("sha256").update(text).digest("hex");
  return pruefsumme.slice(0, 8);
}

async function mitAttrappe(t, optionen, ablauf) {
  const attrappe = await starteBetterStackAttrappe(optionen);
  t.after(async () => {
    mock.restoreAll();
    await attrappe.close();
  });
  mock.method(console, "error", () => {});
  return ablauf(attrappe);
}

test("S3: eine Betriebsmeldung geht als genau ein alert-Vorfall per POST an den Eingang", FRIST, async (t) => {
  await mitAttrappe(t, {}, async (attrappe) => {
    await melde({ adresse: attrappe.url, mandant: "t_eins" });
    await offeneArbeitAbwarten();
    assert.equal(attrappe.meldungen.length, 1);
    const [meldung] = attrappe.meldungen;
    assert.equal(meldung.methode, "POST");
    assert.equal(meldung.contentType, "application/json");
    assert.deepEqual(Object.keys(meldung.koerper).sort(), ["incident", "text"]);
    assert.deepEqual(Object.keys(meldung.koerper.incident).sort(), ["id", "status"]);
    assert.equal(meldung.status, "alert");
    assert.equal(meldung.text, `${MELDEZEILE_VOR_MANDANT}t_eins${MELDEZEILE_NACH_MANDANT}`);
  });
});

test("S16: zwei Meldezeilen im selben Lauf ergeben zwei verschiedene Vorfall-Schluessel mit Kurz-Hash", FRIST, async (t) => {
  await mitAttrappe(t, {}, async (attrappe) => {
    await melde({ adresse: attrappe.url, mandant: "t_eins" });
    await melde({ adresse: attrappe.url, mandant: "t_zwei" });
    await attrappe.aufMeldungen(2);
    const ids = attrappe.meldungen.map((meldung) => meldung.id);
    assert.equal(new Set(ids).size, 2);
    for (const meldung of attrappe.meldungen) {
      const kurzHash = kurzHashVon(meldung.text);
      assert.match(meldung.id, /^stripe-money-event:\d{4}-\d\d-\d\dT[\d:.]+Z:[0-9a-f]{8}$/);
      assert.ok(meldung.id.endsWith(`:${kurzHash}`));
    }
  });
});

test("Antwortet Better Stack mit 500, bleibt es bei einem Versuch", FRIST, async (t) => {
  await mitAttrappe(t, { antwortStatus: 500 }, async (attrappe) => {
    await melde({ adresse: attrappe.url });
    await offeneArbeitAbwarten();
    assert.equal(attrappe.meldungen.length, 1);
  });
});

test("Ist die Adresse von Better Stack nicht lesbar, wirft nichts, und die geheime Adresse steht nicht im Protokoll", FRIST, async (t) => {
  const protokoll = [];
  for (const art of ["log", "warn", "error"]) t.mock.method(console, art, (...teile) => protokoll.push(teile.join(" ")));
  const zugestellt = await sendeVorfall({ ...VORFALL, adresse: `kein-url-${GEHEIMER_PFAD}` });
  assert.equal(zugestellt, false);
  assert.ok(!protokoll.join("\n").includes(GEHEIMER_PFAD), "die geheime Adresse steht im Protokoll");
});

test("Antwortet Better Stack nicht, wartet Hermes 5 Sekunden und gibt den Vorfall dann als nicht zugestellt auf", FRIST, async (t) => {
  await mitAttrappe(t, { halten: true }, async (attrappe) => {
    steuereTestUhr({ art: "anhalten" });
    let ergebnis = "offen";
    const sendung = sendeVorfall({ ...VORFALL, adresse: attrappe.url }).then((zugestellt) => {
      ergebnis = zugestellt;
    });
    await attrappe.aufMeldungen(1);
    steuereTestUhr({ art: "vorstellen", ms: 4999 });
    await new Promise((weiter) => setImmediate(weiter));
    assert.equal(ergebnis, "offen", "nach 4999 ms wartet Hermes noch");
    steuereTestUhr({ art: "vorstellen", ms: 1 });
    await sendung;
    assert.equal(ergebnis, false, "nach 5000 ms gilt der Vorfall als nicht zugestellt");
  });
});
