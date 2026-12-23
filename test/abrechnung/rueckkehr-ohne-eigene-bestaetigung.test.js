import assert from "node:assert/strict";
import { test } from "node:test";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore } from "../pg-helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const SUB = "sub-ohne-bestaetigung";
const MANDANT = "t_sub-ohne-bestaetigung";
const KUNDE = "cus_ohne_bestaetigung";
const KARTE = "pm_ohne_bestaetigung";
const ABO = "sub_ohne_bestaetigung_1";
const SITZUNG = "cs_ohne_bestaetigung";
const EMAIL = "ohne-bestaetigung@kunde.invalid";
const PERIODE_ANFANG = 1890864000;
const PERIODE_ENDE = 1893456000;
const ALTE_ZUSTIMMUNG = Object.freeze({ at: "2026-09-01T08:00:00.000Z", version: "widerruf-beginn-v1-de" });
const KONFIG = {
  paymentEnabled: true,
  publicUrl: "https://ohne-bestaetigung.invalid",
  stripeStarterPriceId: "price_starter",
  stripeBusinessPriceId: "price_business",
  stripeCustomerRetryDelayMs: 0,
};
const WIDERRUF_SQL =
  "SELECT widerruf_beginn_at, widerruf_beginn_version, widerruf_bestaetigt_abo FROM tenant WHERE id = $1";
const ALTE_ZUSTIMMUNG_SQL =
  "UPDATE tenant SET widerruf_beginn_at = $2, widerruf_beginn_version = $3 WHERE id = $1";

function stripeAbo() {
  return {
    id: ABO,
    object: "subscription",
    customer: KUNDE,
    status: "active",
    cancel_at_period_end: false,
    cancel_at: null,
    default_payment_method: { id: KARTE, object: "payment_method", type: "card" },
    items: {
      object: "list",
      data: [
        {
          id: `si_${ABO}`,
          price: { id: KONFIG.stripeStarterPriceId },
          current_period_start: PERIODE_ANFANG,
          current_period_end: PERIODE_ENDE,
        },
      ],
    },
  };
}

function stripe() {
  return {
    getSubscriptionCheckoutResult: async () => ({
      customerId: KUNDE,
      paymentMethodId: KARTE,
      subscriptionId: ABO,
      currentPeriodStart: PERIODE_ANFANG,
      currentPeriodEnd: PERIODE_ENDE,
      planSlug: "starter",
    }),
    listCustomerSubscriptions: async (kunde) => (kunde === KUNDE ? [stripeAbo()] : []),
    retrievePaymentMethodType: async () => "card",
  };
}

async function bestandskundeMitAlterZustimmung() {
  const { store, db, runner } = await makePgTestStore();
  store.load().tenants.push({
    id: MANDANT,
    status: "active",
    idpSubject: SUB,
    widerrufBeginnAt: ALTE_ZUSTIMMUNG.at,
    widerrufBeginnVersion: ALTE_ZUSTIMMUNG.version,
  });
  store.save();
  await store.drainFlushes();
  await store.setTenantStripe(MANDANT, { customerId: KUNDE });
  const mails = [];
  const nachweise = [];
  const app = await starteSelfServiceApp({
    store,
    runner,
    secret: WEB_SITZUNGS_GEHEIMNIS,
    sub: SUB,
    tenantId: MANDANT,
    email: EMAIL,
    audit: () => {},
    config: withConfigNamespaces(KONFIG),
    billing: stripe(),
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    auditStore: { record: async (eintrag) => void nachweise.push(eintrag.action) },
    mailer: { sendMail: async (mail) => void mails.push(mail.subject) },
  });
  await db.query(ALTE_ZUSTIMMUNG_SQL, [MANDANT, ALTE_ZUSTIMMUNG.at, ALTE_ZUSTIMMUNG.version]);
  return { ...app, db, mails, nachweise };
}

async function widerrufSpalten(db) {
  const { rows } = await db.query(WIDERRUF_SQL, [MANDANT]);
  const [zeile] = rows;
  return {
    at: zeile.widerruf_beginn_at === null ? null : new Date(zeile.widerruf_beginn_at).toISOString(),
    version: zeile.widerruf_beginn_version,
    bestaetigtesAbo: zeile.widerruf_bestaetigt_abo,
  };
}

test("Rückkehr von der Bezahlseite bei gespeicherter alter Zustimmung: keine eigene Bestätigungsmail, kein Eintrag zur Mail", async () => {
  const hermes = await bestandskundeMitAlterZustimmung();
  try {
    const antwort = await request(
      "GET",
      `${hermes.base}/api/self-service/billing/return?session_id=${SITZUNG}&plan=starter`,
      { cookie: hermes.cookie },
    );

    assert.equal(antwort.location, "/app?sub=ok", "die Rückkehr führt wie bisher auf den Erfolgsweg");
    assert.deepEqual(hermes.mails, [], "nach der Rückkehr verschickt Hermes keine eigene Bestätigungsmail");
    assert.deepEqual(
      hermes.nachweise.filter((aktion) => aktion.startsWith("abo_bestaetigung")),
      [],
      "kein Nachweis zu einer Bestätigungsmail",
    );
  } finally {
    await hermes.close();
  }
});

test("Rückkehr von der Bezahlseite bei gespeicherter alter Zustimmung: kein Zeitpunkt und keine Bestätigungsmarke geschrieben, die alte Zustimmung bleibt als Beleg", async () => {
  const hermes = await bestandskundeMitAlterZustimmung();
  try {
    await request("GET", `${hermes.base}/api/self-service/billing/return?session_id=${SITZUNG}&plan=starter`, {
      cookie: hermes.cookie,
    });

    assert.deepEqual(
      await widerrufSpalten(hermes.db),
      { ...ALTE_ZUSTIMMUNG, bestaetigtesAbo: null },
      "die Rückkehr schreibt weder Zeitpunkt noch Bestätigungsmarke zur Zustimmung",
    );
  } finally {
    await hermes.close();
  }
});
