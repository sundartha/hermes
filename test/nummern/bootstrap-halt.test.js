import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { before, describe, test } from "node:test";

import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { fakeProvisioner, seedState } from "../helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { legeMandantAn, legeNummernAn, makePgTestStore, starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";
import { nummernFreigabe } from "../../src/nummern/eingang.ts";
import { stripeAboAttrappe } from "../helpers/stripe-abo-attrappe.js";
import { bindungSaeen } from "../gemeinsam/ausfall-speicher.js";
import { stripeRouteMitVerarbeitung } from "../gemeinsam/stripe-route-mit-verarbeitung.js";
import { BOOTSTRAP_TENANT_ID as BOOTSTRAP_MANDANT } from "../../src/begriffe/mandant.ts";

const BOOTSTRAP_NUMMER = "+15005550006";
const ANDERE_NUMMER = "+15005550007";
const SMS_ZIEL = "+15005550009";
const HTTP_OK = 200;
const EINMAL = 1;
const KEINE = 0;
const SCHRANKE_PFAD = "/schranke";
const SMS_PFAD = "/v2/messages";
const MS_JE_SEKUNDE = 1_000;
const HALT_ZWECK = "bootstrap_number_hold";
const ZEITPUNKT = "2026-01-01T00:00:00.000Z";
const HALT_NOTIZ = "abgeleitet aus der aktiven Bootstrap-Nummer (Halt gegen Freigabe)";
const ABO = "sub_bootstrap_halt";
const STRIPE_KUNDE = "cus_bootstrap_halt";
const STRIPE_KONFIG = {
  stripeStarterPriceId: "price_starter_bootstrap_halt",
  stripeBusinessPriceId: "price_business_bootstrap_halt",
};
const KUENDIGUNG_ZUM_S = 1767225600;
const GEKUENDIGTE_KOPIE = { subscriptionId: ABO, cancelAtPeriodEnd: true, endetAm: KUENDIGUNG_ZUM_S, zustand: "aktiv" };
const beendetesAbo = () => ({
  id: ABO,
  object: "subscription",
  customer: STRIPE_KUNDE,
  status: "canceled",
  cancel_at_period_end: true,
  items: { object: "list", data: [{ id: `si_${ABO}`, price: { id: STRIPE_KONFIG.stripeStarterPriceId }, current_period_end: KUENDIGUNG_ZUM_S }] },
});

const stripeMitBeendetemAbo = stripeAboAttrappe(() => [beendetesAbo()]);

const NUTZUNG_SQL = `SELECT id, e164, purpose, provider, tenant_id AS "tenantId", note,
  bound_at::text AS "boundAt", released_at::text AS "releasedAt"
  FROM platform_number_use ORDER BY bound_at, id`;

async function bestandVon(srv) {
  const { rows } = await srv.sql(NUTZUNG_SQL);
  return { ...(await srv.leseSpeicher()), platformNumberUse: rows };
}

function offeneHalte(zustand) {
  return zustand.platformNumberUse.filter((zeile) => zeile.purpose === HALT_ZWECK && zeile.releasedAt === null);
}

function bootstrapSeed(e164) {
  return seedState({
    tenants: [
      {
        id: BOOTSTRAP_MANDANT,
        status: "active",
        firstName: "Betreiber",
        ownerName: "Betreiber Halt",
        stripeSubscriptionId: ABO,
        stripeCancelAtPeriodEnd: true,
      },
    ],
    numbers: [
      {
        id: "num_halt",
        e164,
        tenantId: BOOTSTRAP_MANDANT,
        provider: "telnyx",
        status: "active",
        providerNumberId: "ext_halt",
        providerAgentPhoneNumberId: "phnum_halt",
      },
    ],
  });
}

function aboEnde() {
  const koerper = JSON.stringify({
    id: "evt_bootstrap_halt",
    type: "customer.subscription.deleted",
    created: Math.floor(Date.now() / MS_JE_SEKUNDE),
    data: { object: { id: ABO, customer: STRIPE_KUNDE, metadata: { tenant_ref: BOOTSTRAP_MANDANT } } },
  });
  const zeit = Math.floor(Date.now() / MS_JE_SEKUNDE);
  const mac = createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${koerper}`).digest("hex");
  return {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": `t=${zeit},v1=${mac}` },
    body: koerper,
  };
}

test("K1: Start mit leerem Speicher meldet die Heilung genau einmal an Better Stack, nicht per SMS", async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const vorfaelle = await starteBetterStackAttrappe();
  const sms = await starteAnbieterServer(({ req, vermerke, res }) => {
    if (req.url === SMS_PFAD) vermerke({ pfad: req.url });
    res.writeHead(HTTP_OK, { "content-type": "application/json" }).end("{}");
  });
  t.after(() => Promise.all([vorfaelle.close(), sms.close()]));
  const srv = await starteHermesAufEchtemPostgres(db.adresse, {
    BOOTSTRAP_E164: BOOTSTRAP_NUMMER,
    BOOTSTRAP_PROVIDER: "telnyx",
    BETTERSTACK_ALERT_URL: vorfaelle.url,
    TELNYX_API_KEY: "test",
    TELNYX_API_BASE: sms.url,
    PLATFORM_ALERT_SMS_TO: SMS_ZIEL,
  });
  try {
    const heilungen = () => vorfaelle.meldungen.filter(({ id }) => id.startsWith("bootstrap-heal:"));
    await warteBis(t, { quellen: [vorfaelle.ereignisse] }, () => heilungen().length >= EINMAL);
    await Promise.all([vorfaelle.schranke(), abrufMitFrist(`${sms.url}${SCHRANKE_PFAD}`)]);
    assert.deepEqual(heilungen().map(({ methode, status }) => ({ methode, status })), [{ methode: "POST", status: "alert" }]);
    assert.deepEqual(sms.anfragen, []);
  } finally {
    await srv.stop();
  }
});

async function inDieDatenbank(store, numbers) {
  await legeNummernAn(store, { numbers });
}

async function nummernStatus(store, id) {
  const { numbers } = await store.nummernbildVon(BOOTSTRAP_MANDANT);
  return numbers.find((eintrag) => eintrag.id === id)?.status;
}

test("K3: wechselt die Bootstrap-Nummer, ist die alte Haltezeile geschlossen und die neue offen", async () => {
  const erster = await starteHermesAufTestdatenbank({ seed: bootstrapSeed(BOOTSTRAP_NUMMER), ownerNumber: null });
  let laufend = erster;
  try {
    await erster.sql("UPDATE number SET e164 = $1 WHERE id = 'num_halt'", [ANDERE_NUMMER]);
    laufend = await erster.neustart();
    const nachher = await bestandVon(laufend);
    const alt = nachher.platformNumberUse.find((zeile) => zeile.purpose === HALT_ZWECK && zeile.e164 === BOOTSTRAP_NUMMER);
    assert.notEqual(alt.releasedAt, null);
    const halte = offeneHalte(nachher);
    assert.equal(halte.length, EINMAL);
    assert.equal(halte[0].e164, ANDERE_NUMMER);
  } finally {
    await laufend.stop();
  }
});

const ALERT_ZWECK = "alert_sms_sender";
const GRUND_PLATTFORM = /number=num_halt grund=platform_number_in_use/;

function offeneZeilen(zustand, zweck) {
  return zustand.platformNumberUse.filter((zeile) => zeile.purpose === zweck && zeile.releasedAt === null);
}

async function kuendigeMitStartzeilen(gestartet) {
  const { store, db } = await makePgTestStore();
  for (const kunde of gestartet.tenants.filter(({ id }) => id !== BOOTSTRAP_MANDANT))
    await legeMandantAn(store, kunde.id, { status: kunde.status, ownerName: kunde.ownerName });
  for (const zeile of gestartet.platformNumberUse) {
    const releasedAt = zeile.purpose === ALERT_ZWECK ? ZEITPUNKT : zeile.releasedAt;
    await bindungSaeen(db, { ...zeile, releasedAt });
  }
  await inDieDatenbank(store, structuredClone(gestartet.numbers));
  await store.setTenantStripe(BOOTSTRAP_MANDANT, { customerId: STRIPE_KUNDE });
  await store.setTenantSubscription(BOOTSTRAP_MANDANT, GEKUENDIGTE_KOPIE);
  const vorher = offeneZeilen({ platformNumberUse: await store.plattformBindungenLesen() }, ALERT_ZWECK).length;
  const provisioner = fakeProvisioner();
  const eintraege = [];
  const { route: handler } = stripeRouteMitVerarbeitung({
    mandantFuerStripeKunde: (kunde) => store.findTenantByCustomer(kunde),
    sendeAlarm: () => {},
    numberProvisioner: provisioner,
    nummernFreigabe,
    auditStore: { record: (eintrag) => { eintraege.push(eintrag); return Promise.resolve(); } },
    store,
    workos: null,
    billing: stripeMitBeendetemAbo,
    provision: async () => {},
    sessions: { invalidateByTenant: async () => {} },
    accounts: { setStatus: async () => {} },
    audit: () => {},
    config: withConfigNamespaces({ stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS, paymentEnabled: true, ...STRIPE_KONFIG }),
  });
  const anfrage = aboEnde();
  const antwort = { status: () => antwort, json: () => antwort };
  await handler({ headers: anfrage.headers, rawBody: Buffer.from(anfrage.body) }, antwort);
  return { freigabeOffen: (await store.tenantsPendingContractEndCleanup()).some(({ id }) => id === BOOTSTRAP_MANDANT), nummerStatus: await nummernStatus(store, "num_halt"), provisioner, eintraege, alertOffenVorher: vorher };
}

describe("Der Start leitet aus der aktiven Bootstrap-Nummer eine Haltezeile ab", () => {
  let nachDemStart;
  let nachDemNeustart;

  before(async () => {
    let laufend = await starteHermesAufTestdatenbank({ seed: bootstrapSeed(BOOTSTRAP_NUMMER), ownerNumber: null });
    try {
      nachDemStart = await bestandVon(laufend);
      laufend = await laufend.neustart();
      nachDemNeustart = await bestandVon(laufend);
    } finally {
      await laufend.stop();
    }
  });

  test("K3: der Start legt genau eine offene Haltezeile ohne Mandanten an, ein zweiter Start keine zweite", () => {
    const halte = offeneHalte(nachDemStart);
    assert.deepEqual(
      halte.map(({ e164, tenantId, provider, note }) => ({ e164, tenantId, provider, note })),
      [{ e164: BOOTSTRAP_NUMMER, tenantId: null, provider: "telnyx", note: HALT_NOTIZ }],
    );
    assert.deepEqual(offeneHalte(nachDemNeustart), halte);
  });

  test("K2: kuendigt der Bootstrap-Mandant, haelt allein die abgeleitete Haltezeile seine Nummer, Grund platform_number_in_use", async () => {
    assert.equal(offeneHalte(nachDemStart).length, EINMAL);
    assert.equal(offeneZeilen(nachDemStart, ALERT_ZWECK).length, EINMAL);
    const { freigabeOffen, nummerStatus, provisioner, eintraege, alertOffenVorher } = await kuendigeMitStartzeilen(nachDemStart);
    assert.equal(alertOffenVorher, KEINE);
    assert.deepEqual(provisioner.log, []);
    assert.equal(nummerStatus, "active");
    assert.equal(freigabeOffen, true, "die Nummern-Freigabe bleibt offen");
    assert.equal(eintraege.filter((eintrag) => GRUND_PLATTFORM.test(eintrag.detail)).length, EINMAL);
  });
});
