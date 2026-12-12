import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { SESSION_COOKIE_NAME, signValue } from "../../src/web-auth.js";
import { DOMESTIC_TEST_NUMBER, PLAN_PRICE_BOOT_ENV, seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite, waitForStoreStatePg } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const VORGESTELLT_MS = 123_456;
const KIND_FRIST = { timeout: 60_000 };
const HOECHSTENS_AUF_HINWEIS_WARTEN_MS = 20_000;
const SITZUNG_GUELTIG_SEKUNDEN = 3600;
const PERIODENENDE_S = 1_896_134_400;

const KUNDE = "cus_kuendigung_test_uhr";
const ABO = "sub_kuendigung_test_uhr";
const LOGIN_SUB = "sub-kuendigung-test-uhr";
const SITZUNG = "sitzung-kuendigung-test-uhr";
const ANRUF_FUER_DEN_STARTWERT = "call_kuendigung_startwert";
const EINGANG_SQL = "SELECT cancellation_mail_received_at AS eingang FROM tenant WHERE id = $1";

const bestand = () =>
  seedState({
    tenants: [
      {
        id: BOOTSTRAP_TENANT_ID,
        status: "active",
        idpSubject: LOGIN_SUB,
        stripeCustomerId: KUNDE,
        stripeSubscriptionId: ABO,
        stripePlanSlug: "starter",
        stripeCurrentPeriodEnd: PERIODENENDE_S,
      },
    ],
    calls: [seedCall({ id: ANRUF_FUER_DEN_STARTWERT, from: DOMESTIC_TEST_NUMBER.e164, to: "+4915112345678" })],
  });

async function starteStripeAttrappe() {
  const kuendigungen = [];
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const istKuendigung = req.method === "POST" && req.url === `/v1/subscriptions/${ABO}`;
      if (istKuendigung) kuendigungen.push(req.url);
      res.writeHead(istKuendigung ? HTTP_OK : HTTP_NOT_FOUND, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          istKuendigung ? { id: ABO, cancel_at_period_end: true, current_period_end: PERIODENENDE_S } : {},
        ),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    kuendigungen,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const umgebung = (stripeUrl) => ({
  MULTI_TENANT: "true",
  SELF_SERVICE_ENABLED: "true",
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  WORKOS_API_BASE: "https://workos.kuendigung.invalid",
  PAYMENT_ENABLED: "true",
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_API_BASE: stripeUrl,
  NUMBER_SETUP_FEE_CENTS: "500",
  ...PLAN_PRICE_BOOT_ENV,
});

async function meldeAn(srv) {
  await srv.sql("INSERT INTO account (sub, tenant_id, email, role) VALUES ($1, $2, $3, 'owner')", [
    LOGIN_SUB,
    BOOTSTRAP_TENANT_ID,
    "kunde@kuendigung.invalid",
  ]);
  await srv.sql(
    "INSERT INTO session (id, sub, tenant_id, expires_at) VALUES ($1, $2, $3, now() + ($4 || ' seconds')::interval)",
    [SITZUNG, LOGIN_SUB, BOOTSTRAP_TENANT_ID, String(SITZUNG_GUELTIG_SEKUNDEN)],
  );
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(SITZUNG, WEB_SITZUNGS_GEHEIMNIS))}`;
}

async function zeitpunktEinesHinweises(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${ANRUF_FUER_DEN_STARTWERT}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "busy" }),
  });
  assert.equal(antwort.status, HTTP_OK);
  const stand = await waitForStoreStatePg(
    srv,
    (zustand) => (zustand.notifications ?? []).some((eintrag) => eintrag.callId === ANRUF_FUER_DEN_STARTWERT),
    HOECHSTENS_AUF_HINWEIS_WARTEN_MS,
  );
  return Date.parse(stand.notifications.find((eintrag) => eintrag.callId === ANRUF_FUER_DEN_STARTWERT).at);
}

test("kuendigung-eingang-folgt-der-test-uhr: Kündigung bei angehaltener und um 123456 ms vorgestellter Uhr, der Eingang trägt genau die Zeit der Test-Uhr", KIND_FRIST, async () => {
  const stripe = await starteStripeAttrappe();
  const srv = await starteHermesAufPglite({ env: umgebung(stripe.url), seed: bestand() });
  try {
    const cookie = await meldeAn(srv);
    await uhrAnhalten(srv);
    const angehaltenUm = await zeitpunktEinesHinweises(srv);
    await uhrVorstellen(srv, VORGESTELLT_MS);

    const antwort = await abrufMitFrist(`${srv.localUrl}/api/self-service/billing/cancel`, {
      method: "POST",
      headers: { cookie },
    });
    assert.equal(antwort.status, HTTP_OK, "Hermes nimmt die Kündigung der angemeldeten Kundin an");
    assert.deepEqual(stripe.kuendigungen, [`/v1/subscriptions/${ABO}`]);

    const { rows } = await srv.sql(EINGANG_SQL, [BOOTSTRAP_TENANT_ID]);
    assert.equal(
      rows[0].eingang,
      new Date(angehaltenUm + VORGESTELLT_MS).toISOString(),
      "der Eingang der Kündigung (receivedAt in src/self-service-routes.js) kommt aus der Zeitquelle: " +
        `unter angehaltener und um ${VORGESTELLT_MS} ms vorgestellter Test-Uhr trägt er genau diese Zeit, ` +
        `nicht die echte Uhr (Eingang ${rows[0].eingang}, angehalten um ${new Date(angehaltenUm).toISOString()})`,
    );
  } finally {
    await srv.stop();
    await stripe.close();
  }
});
