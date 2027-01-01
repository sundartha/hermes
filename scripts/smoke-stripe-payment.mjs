#!/usr/bin/env node
import { fileURLToPath } from "url";
import { config } from "../src/config.ts";
import { provisionNumber } from "../src/nummern/eingang.ts";
import { stripeBilling } from "../src/billing/eingang.ts";
import { requestNumber } from "../src/nummern/nummernkauf-regeln.ts";
import { makeDefaultState } from "../src/store/state-ops.js";
import { TENANT_STATUS } from "../src/begriffe/mandant.ts";
import { NUMBER_STATUS } from "../src/begriffe/nummern.ts";
import { kauflandFuer } from "../src/begriffe/rufnummern.ts";
import { fakeProvisioner } from "../test/helpers.js";

const TEST_KEY_PREFIX = "sk_test_";
const TEST_PAYMENT_METHOD = "pm_card_visa";
const SMOKE_TENANT = "t_smoke";
const SMOKE_CONNECTION_ID = "smoke_conn";
const SMOKE_MAX_NUMBERS = 1;
const SMOKE_LAUF = "smoke_lauf";
const PAYMENT_METHODS_PATH = "/v1/payment_methods";
const CUSTOMERS_PATH = "/v1/customers";

export function isTestKey(secretKey) {
  return typeof secretKey === "string" && secretKey.startsWith(TEST_KEY_PREFIX);
}

async function attachTestCard(customerId) {
  const headers = {
    Authorization: `Bearer ${config.billing.stripeSecretKey}`,
    "Content-Type": "application/x-www-form-urlencoded",
  };
  const attachBody = new URLSearchParams({ customer: customerId });
  const attached = await fetch(
    `${config.billing.stripeApiBase}${PAYMENT_METHODS_PATH}/${TEST_PAYMENT_METHOD}/attach`,
    { method: "POST", headers, body: attachBody },
  );
  if (!attached.ok)
    throw new Error(`attach payment_method fehlgeschlagen: HTTP ${attached.status}`);
  const attachedPaymentMethodId = (await attached.json().catch(() => ({}))).id;
  if (!attachedPaymentMethodId) throw new Error("attach payment_method lieferte keine id");

  const defaultBody = new URLSearchParams();
  defaultBody.set("invoice_settings[default_payment_method]", attachedPaymentMethodId);
  const setDefault = await fetch(`${config.billing.stripeApiBase}${CUSTOMERS_PATH}/${customerId}`, {
    method: "POST",
    headers,
    body: defaultBody,
  });
  if (!setDefault.ok)
    throw new Error(`set default_payment_method fehlgeschlagen: HTTP ${setDefault.status}`);
  return attachedPaymentMethodId;
}

function report(smokePass, lines) {
  console.log(`smokePass=${smokePass}`);
  for (const line of lines) console.log(`  ${line}`);
  process.exit(smokePass ? 0 : 1);
}

function nurImSpeicher(number) {
  return {
    preisMerken: async ({ cents }) => Object.assign(number, { monthlyCostCents: cents }),
    nummerAktivieren: async ({ e164, providerNumberId }) =>
      Object.assign(number, { status: NUMBER_STATUS.ACTIVE, e164, providerNumberId }),
    nummerScheitern: async () => Object.assign(number, { status: NUMBER_STATUS.FAILED }),
  };
}

async function main() {
  if (!isTestKey(config.billing.stripeSecretKey)) {
    report(false, ["STRIPE_SECRET_KEY fehlt oder ist KEIN sk_test_-Key (fail-closed, nie live)"]);
  }

  const state = makeDefaultState();

  const { customerId } = await stripeBilling.createCustomer({ tenantRef: SMOKE_TENANT });
  const paymentMethodId = await attachTestCard(customerId);
  state.tenants.push({
    id: SMOKE_TENANT,
    status: TENANT_STATUS.ACTIVE,
    stripeCustomerId: customerId,
    stripePaymentMethodId: paymentMethodId,
    stripePaymentMethodType: "card",
  });

  const requested = requestNumber({ ...state, numbers: [], provisioningJobs: [] }, {
    tenantId: SMOKE_TENANT,
    maxNumbersPerTenant: SMOKE_MAX_NUMBERS,
  });
  if (!requested.ok) report(false, [`requestNumber fehlgeschlagen: ${requested.fehler}`]);

  const { number } = requested.wert;
  const { number: gekauft } = await provisionNumber(
    nurImSpeicher(number),
    { provisioner: fakeProvisioner() },
    {
      number,
      lauf: SMOKE_LAUF,
      countryCode: kauflandFuer(config.provisioning.provisioningCountry),
      connectionId: SMOKE_CONNECTION_ID,
    },
  );

  const ok = gekauft.status === NUMBER_STATUS.ACTIVE;
  report(ok, [
    `customer=${customerId}`,
    `numberStatus=${gekauft.status} (erwartet: ${NUMBER_STATUS.ACTIVE})`,
  ]);
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) main().catch((err) => report(false, [`Smoke fehlgeschlagen: ${err.message}`]));
