import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";

import { DOMESTIC_TEST_NUMBER, PLAN_PRICE_BOOT_ENV, seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite, waitForStoreStatePg } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";

const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1000;
const MS_JE_STUNDE = 60 * 60 * MS_JE_SEKUNDE;
const ZAHLUNGSFRIST_STUNDEN = 72;
const VORGESTELLT_MS = 123_456;
const KIND_FRIST = { timeout: 60_000 };
const HOECHSTENS_AUF_HINWEIS_WARTEN_MS = 20_000;

const KUNDE = "cus_zahlungsfrist_test_uhr";
const ANRUF_FUER_DEN_STARTWERT = "call_zahlungsfrist_startwert";
const WEBHOOK_PFAD = "/webhooks/stripe";
const FRIST_SQL = "SELECT stripe_billing_hold AS sperre, stripe_billing_hold_due_at AS faellig FROM tenant WHERE id = $1";

const ZAHLUNG_ENV = {
  SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
  WORKOS_API_BASE: "https://workos.zahlungsfrist.invalid",
  PAYMENT_ENABLED: "true",
  STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
  STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
  STRIPE_API_BASE: "http://127.0.0.1:9",
  NUMBER_SETUP_FEE_CENTS: "500",
  ...PLAN_PRICE_BOOT_ENV,
};

const bestand = () =>
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", stripeCustomerId: KUNDE }],
    calls: [seedCall({ id: ANRUF_FUER_DEN_STARTWERT, from: DOMESTIC_TEST_NUMBER.e164, to: "+4915112345678" })],
  });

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

async function sendeZahlungOffen(srv, signiertUmMs) {
  const rumpf = JSON.stringify({
    id: "evt_zahlungsfrist_test_uhr",
    type: "invoice.payment_action_required",
    data: { object: { customer: KUNDE } },
  });
  const zeit = Math.floor(signiertUmMs / MS_JE_SEKUNDE);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  return abrufMitFrist(`${srv.localUrl}${WEBHOOK_PFAD}`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": `t=${zeit},v1=${mac}` },
    body: rumpf,
  });
}

test("zahlungsfrist-folgt-der-test-uhr: offene Zahlung bei angehaltener und vorgestellter Uhr, die Frist endet genau 72 Stunden nach der Zeit der Test-Uhr", KIND_FRIST, async () => {
  const srv = await starteHermesAufPglite({ env: ZAHLUNG_ENV, seed: bestand() });
  try {
    await uhrAnhalten(srv);
    const angehaltenUm = await zeitpunktEinesHinweises(srv);
    await uhrVorstellen(srv, VORGESTELLT_MS);

    const antwort = await sendeZahlungOffen(srv, angehaltenUm + VORGESTELLT_MS);
    assert.equal(antwort.status, HTTP_OK, "Hermes nimmt das frisch signierte Stripe-Ereignis an");

    const { rows } = await srv.sql(FRIST_SQL, [BOOTSTRAP_TENANT_ID]);
    assert.equal(rows[0].sperre, "payment_action");
    assert.equal(
      Date.parse(rows[0].faellig),
      angehaltenUm + VORGESTELLT_MS + ZAHLUNGSFRIST_STUNDEN * MS_JE_STUNDE,
      "die Zahlungsfrist (PAYMENT_ACTION_GRACE_HOURS in src/billing/money-events.ts) beginnt mit der Zeit der Zeitquelle: " +
        `unter angehaltener und um ${VORGESTELLT_MS} ms vorgestellter Test-Uhr endet sie genau 72 Stunden nach dieser Zeit, ` +
        `nicht nach der echten Uhr (faellig ${rows[0].faellig}, angehalten um ${new Date(angehaltenUm).toISOString()})`,
    );
  } finally {
    await srv.stop();
  }
});
