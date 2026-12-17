import { assertTelnyxOk } from "./errors.ts";
import { parseDecimalToMicroCents } from "../../../begriffe/kosten-umrechnung.ts";
import { telnyxAuthHeaders as authHeaders, telnyxUrl as url } from "./http.ts";
import { assertKaufbareRufnummer, assertKaufbaresLand } from "../../../store.js";
import { BESTELLSTATUS } from "../../../begriffe/nummern-vergabe.ts";
import { HTTP_SERVER_ERROR, HTTP_TOO_MANY_REQUESTS } from "../../../utils/http.ts";
import { anfrage } from "../../../utils/anfrage.ts";
import { stelleWecker } from "../../../utils/zeitquelle.ts";

const AVAILABLE_PATH = "/v2/available_phone_numbers";
const ORDERS_PATH = "/v2/number_orders";
const NUMBERS_PATH = "/v2/phone_numbers";
const DEFAULT_SEARCH_LIMIT = 1;
const INCLUDE_TELNYX_DETAIL = { includeDetail: true };
const SUCHE_FEHLER_MIT_STATUS = { ...INCLUDE_TELNYX_DETAIL, attachStatus: true };

const RESOURCE_POLL_ATTEMPTS = 8;
const RESOURCE_POLL_INTERVAL_MS = 1000;
const NUMMERN_LESEN_FRIST_MS = 10_000;
const NUMMER_FREIGEBEN_FRIST_MS = 15_000;
const NUMMER_KAUFEN_FRIST_MS = 30_000;
const sleep = (ms) => new Promise((resolve) => stelleWecker(resolve, ms));

async function resolveNumberId(e164) {
  for (let attempt = 0; attempt < RESOURCE_POLL_ATTEMPTS; attempt++) {
    const query = new URLSearchParams();
    query.set("filter[phone_number]", e164);
    const res = await anfrage(`${url(NUMBERS_PATH)}?${query}`, {
      headers: authHeaders(),
      fristMs: NUMMERN_LESEN_FRIST_MS,
    });
    await assertTelnyxOk(res, "resolveNumberId", INCLUDE_TELNYX_DETAIL);
    const json = await res.json().catch(() => ({}));
    const data = json.data || [];
    const id = (data.find((d) => d.phone_number === e164) || data[0] || {}).id;
    if (id) return id;
    if (attempt < RESOURCE_POLL_ATTEMPTS - 1) await sleep(RESOURCE_POLL_INTERVAL_MS);
  }
  throw new Error("Telnyx orderNumber: phone_number-Ressource nicht aufloesbar (Order async pending)");
}

function markiereOffen(err) {
  return Object.assign(err, { bestellungOffen: true });
}

const vorlaeufig = (status) => status === HTTP_TOO_MANY_REQUESTS || status >= HTTP_SERVER_ERROR;

function providerPriceOf(costInformation) {
  if (!costInformation) return null;
  const currency = String(costInformation.currency || "").trim().toUpperCase();
  const upfrontMicroCents = parseDecimalToMicroCents(costInformation.upfront_cost);
  const monthlyMicroCents = parseDecimalToMicroCents(costInformation.monthly_cost);
  if (!currency || upfrontMicroCents === null || monthlyMicroCents === null) return null;
  return { upfrontMicroCents, monthlyMicroCents, currency };
}

export const telnyxNumberProvisioning = {
  async searchNumbers({ countryCode, type, limit = DEFAULT_SEARCH_LIMIT }) {
    assertKaufbaresLand(countryCode, "Telnyx searchNumbers");
    const query = new URLSearchParams();
    query.set("filter[country_code]", countryCode);
    query.append("filter[features][]", "voice");
    query.set("filter[limit]", String(limit));
    if (type) query.set("filter[phone_number_type]", type);
    const res = await anfrage(`${url(AVAILABLE_PATH)}?${query}`, {
      headers: authHeaders(),
      fristMs: NUMMERN_LESEN_FRIST_MS,
    });
    await assertTelnyxOk(res, "searchNumbers", SUCHE_FEHLER_MIT_STATUS);
    const json = await res.json().catch(() => ({}));
    return (json.data || []).map((d) => {
      const available = { e164: d.phone_number };
      const price = providerPriceOf(d.cost_information);
      if (price) available.price = price;
      return available;
    });
  },

  async orderNumber({ e164, connectionId, customerReference }) {
    assertKaufbareRufnummer(e164, "Telnyx orderNumber");
    if (!customerReference) throw new Error("Telnyx orderNumber: customerReference fehlt");
    const body = { phone_numbers: [{ phone_number: e164 }], customer_reference: customerReference };
    if (connectionId) body.connection_id = connectionId;
    const res = await anfrage(url(ORDERS_PATH), {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(body),
      fristMs: NUMMER_KAUFEN_FRIST_MS,
    }).catch((err) => {
      throw markiereOffen(err);
    });
    await assertTelnyxOk(res, "orderNumber", SUCHE_FEHLER_MIT_STATUS).catch((err) => {
      throw vorlaeufig(err.providerStatus) ? markiereOffen(err) : err;
    });
    const json = await res.json().catch(() => ({}));
    if (json.data?.status === BESTELLSTATUS.GESCHEITERT)
      throw new Error("Telnyx orderNumber: Bestellung mit Status failure");
    const orderedE164 = (json.data?.phone_numbers || [])[0]?.phone_number || e164;
    const providerNumberId = await resolveNumberId(orderedE164).catch((err) => {
      throw markiereOffen(err);
    });
    return { e164: orderedE164, providerNumberId };
  },

  async bestellungenZurReferenz(customerReference) {
    const query = new URLSearchParams();
    query.set("filter[customer_reference]", customerReference);
    const res = await anfrage(`${url(ORDERS_PATH)}?${query}`, {
      headers: authHeaders(),
      fristMs: NUMMERN_LESEN_FRIST_MS,
    });
    await assertTelnyxOk(res, "bestellungenZurReferenz", INCLUDE_TELNYX_DETAIL);
    const json = await res.json().catch(() => ({}));
    const bestellungen = (Array.isArray(json.data) ? json.data : []).filter(
      (bestellung) => bestellung?.customer_reference === customerReference,
    );
    return Promise.all(
      bestellungen.map(async (bestellung) => {
        const e164 = (bestellung.phone_numbers || [])[0]?.phone_number ?? null;
        const ergebnis = { status: bestellung.status, e164 };
        if (bestellung.status === BESTELLSTATUS.ERFOLG && e164)
          ergebnis.providerNumberId = await resolveNumberId(e164);
        return ergebnis;
      }),
    );
  },

  async releaseNumber(providerNumberId) {
    const res = await anfrage(`${url(NUMBERS_PATH)}/${providerNumberId}`, {
      method: "DELETE",
      headers: authHeaders(),
      fristMs: NUMMER_FREIGEBEN_FRIST_MS,
    });
    await assertTelnyxOk(res, "releaseNumber", { ...INCLUDE_TELNYX_DETAIL, attachStatus: true });
  },
};
