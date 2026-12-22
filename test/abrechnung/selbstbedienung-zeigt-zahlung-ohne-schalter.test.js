import assert from "node:assert/strict";
import { test } from "node:test";

import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { makePgTestStore } from "../pg-helpers.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";

const HTTP_OK = 200;
const EINRICHTUNG_RUFNUMMER_CENT = 200;
const PERIODENENDE_S = 1_893_456_000;
const STARTER_INKLUSIVMINUTEN = 30;

const MANDANT = "t_portal-ohne-schalter";
const IDENTITAET = "portal-ohne-schalter";
const KUNDE = "cus_portal_ohne_schalter";
const KARTE = "pm_portal_ohne_schalter";

async function startePortal({ aktiv }) {
  const { store, runner } = await makePgTestStore();
  store
    .load()
    .tenants.push({
      id: MANDANT,
      status: aktiv ? "active" : "suspended",
      firstName: "Kunde",
      ownerName: "Kunde",
      idpSubject: IDENTITAET,
    });
  store.save();
  await store.drainFlushes();
  await store.setTenantStripe(MANDANT, { customerId: KUNDE, paymentMethodId: KARTE });
  await store.setTenantSubscription(MANDANT, {
    subscriptionId: "sub_portal_ohne_schalter",
    planSlug: "starter",
    currentPeriodEnd: PERIODENENDE_S,
    cancelAtPeriodEnd: false,
  });
  return starteSelfServiceApp({
    store,
    runner,
    secret: WEB_SITZUNGS_GEHEIMNIS,
    sub: IDENTITAET,
    tenantId: MANDANT,
    email: "portal-ohne-schalter@kunde.invalid",
    aktiv,
    audit: () => {},
    config: withConfigNamespaces({
      paymentEnabled: false,
      publicUrl: "https://test.local",
      paymentCurrency: "eur",
      minutenJeTarif: KONTINGENT_JE_TARIF,
    }),
    billing: {},
    provision: async () => {},
    auditStore: { record: async () => {} },
  });
}

async function lies(app, pfad) {
  const res = await abrufMitFrist(`${app.base}${pfad}`, { headers: { cookie: app.cookie } });
  return { status: res.status, koerper: await res.json() };
}

test("Portal mit ausgeschaltetem Zahlungsschalter: Zustand zeigt Karte, Abo, Kontingent und die Einrichtungsgebühr", async () => {
  const app = await startePortal({ aktiv: true });
  try {
    const { status, koerper } = await lies(app, "/api/self-service/state");
    assert.equal(status, HTTP_OK);
    assert.equal(
      koerper.hasCard,
      true,
      "die hinterlegte Karte steht im Zustand, auch mit ausgeschaltetem Schalter",
    );
    assert.deepEqual(
      koerper.subscription,
      {
        planSlug: "starter",
        currentPeriodEnd: PERIODENENDE_S,
        cancelAtPeriodEnd: false,
        zustand: null,
      },
      "das laufende Abo steht im Zustand",
    );
    assert.deepEqual(
      koerper.quota,
      {
        includedMinutes: STARTER_INKLUSIVMINUTEN,
        usedMinutes: 0,
        remainingMinutes: STARTER_INKLUSIVMINUTEN,
        exhausted: false,
      },
      "das Kontingent des Starter-Abos steht im Zustand",
    );
    assert.equal(
      koerper.numberSetupFeeCents,
      EINRICHTUNG_RUFNUMMER_CENT,
      "der Zustand nennt den Preis Einrichtung Rufnummer aus dem Katalog",
    );
    assert.equal("paymentEnabled" in koerper, false, "der Zustand hat kein Feld paymentEnabled");
  } finally {
    await app.close();
  }
});

test("Aktivierung mit ausgeschaltetem Zahlungsschalter: Zahlungsstatus nennt Karte und Einrichtungsgebühr ohne Feld paymentEnabled", async () => {
  const app = await startePortal({ aktiv: false });
  try {
    const { status, koerper } = await lies(app, "/api/self-service/billing/status");
    assert.equal(status, HTTP_OK);
    assert.equal(
      "paymentEnabled" in koerper,
      false,
      "der Zahlungsstatus hat kein Feld paymentEnabled mehr",
    );
    assert.equal(koerper.hasCard, true);
    assert.equal(koerper.planSlug, "starter");
    assert.equal(
      koerper.numberSetupFeeCents,
      EINRICHTUNG_RUFNUMMER_CENT,
      "der Zahlungsstatus nennt den Preis Einrichtung Rufnummer aus dem Katalog",
    );
    assert.equal(koerper.currency, "eur");
  } finally {
    await app.close();
  }
});
