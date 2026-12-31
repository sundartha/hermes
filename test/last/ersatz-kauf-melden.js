import assert from "node:assert/strict";

import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { antworteMit, starteEmpfaenger, starteErsatz, ZUGANGS_KOPF, zweiRunden } from "./ersatz-starten.js";

const HTTP_OK = 200;
const KASSE_BEZAHLT = "checkout.session.completed";

export const KAUFMELDUNGEN = Object.freeze([KASSE_BEZAHLT, "customer.subscription.created", "invoice.paid"]);

export async function alleStripeMeldungenZugestellt(ersatz) {
  while ((await ersatz.status()).offeneStripeMeldungen > 0) await zweiRunden();
}

async function sende(ersatz, pfad, { typ, koerper }) {
  const antwort = await ersatz.hole(pfad, { method: "POST", headers: { ...ZUGANGS_KOPF, "content-type": typ }, body: koerper });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `POST ${pfad}: ${text}`);
  return JSON.parse(text);
}

export async function kaufeAmErsatz(t, hermesAntwortet, umgebung = {}) {
  const zurKasse = () => empfaenger.meldungen().filter(({ daten }) => daten.type === KASSE_BEZAHLT);
  const empfaenger = await starteEmpfaenger(t, ({ daten }, antwort) => antworteMit(antwort, daten.type === KASSE_BEZAHLT ? hermesAntwortet[zurKasse().length - 1] : HTTP_OK));
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: empfaenger.url, ...umgebung });
  const felder = { mode: "subscription", ui_mode: "elements", return_url: "https://agent.test/rueckkehr", "line_items[0][price]": PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID };
  const { id } = await sende(ersatz, "/v1/checkout/sessions", { typ: "application/x-www-form-urlencoded", koerper: new URLSearchParams(felder).toString() });
  await sende(ersatz, "/ersatz/kasse-bezahlen", { typ: "application/json", koerper: JSON.stringify({ kasse: id, email: "kaeufer@last.invalid" }) });
  return { ersatz, empfaenger };
}
