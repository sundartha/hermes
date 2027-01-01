import { z } from "zod";
import { antwortJson, felder } from "./antwort.ts";
import { assertTelnyxOk } from "./errors.ts";
import {
  parseDecimalToMicroCents,
  assertKaufbareRufnummer,
  assertKaufbaresLand,
  BESTELLSTATUS,
} from "../../../begriffe/eingang.ts";
import { telnyxAuthHeaders as authHeaders, telnyxUrl as url } from "./http.ts";
import {
  HTTP_SERVER_ERROR,
  HTTP_TOO_MANY_REQUESTS,
  anfrage,
  stelleWecker,
} from "../../../utils/eingang.ts";

const AVAILABLE_PATH = "/v2/available_phone_numbers";
const ORDERS_PATH = "/v2/number_orders";
const NUMBERS_PATH = "/v2/phone_numbers";
const DEFAULT_SEARCH_LIMIT = 1;
const NUMMERN_SEITENGROESSE = 250;
const NUMMERN_SEITEN_HOECHSTENS = 200;
const INCLUDE_TELNYX_DETAIL = { includeDetail: true };
const SUCHE_FEHLER_MIT_STATUS = { ...INCLUDE_TELNYX_DETAIL, attachStatus: true };

const RESOURCE_POLL_ATTEMPTS = 8;
const RESOURCE_POLL_INTERVAL_MS = 1000;
const NUMMERN_LESEN_FRIST_MS = 10_000;
const NUMMER_FREIGEBEN_FRIST_MS = 15_000;
const NUMMER_KAUFEN_FRIST_MS = 30_000;

type Antwort = Awaited<ReturnType<typeof anfrage>>;

interface Preis {
  upfrontMicroCents: number;
  monthlyMicroCents: number;
  currency: string;
}

interface Suche {
  countryCode: string | undefined;
  type?: string | undefined;
  limit?: number;
}

interface Kauf {
  e164: string;
  connectionId?: string | undefined;
  customerReference: string;
  freigabe?: string;
}

const TEXT = z.unknown().transform((wert) => {
  const text = String(wert);
  return wert ? text : "";
});
const EINTRAEGE = z.array(z.unknown());
const EINTRAEGE_ODER_KEINE = EINTRAEGE.catch([]);

const ANTWORT = felder({ data: z.unknown(), meta: z.unknown() });
const SEITENANGABE = felder({ total_pages: z.unknown() });
const TREFFER = felder({ phone_number: TEXT, cost_information: z.unknown() });
const PREIS = felder({ currency: TEXT, upfront_cost: z.unknown(), monthly_cost: z.unknown() });
const BESTELLUNG = felder({ status: TEXT, customer_reference: z.unknown(), phone_numbers: EINTRAEGE_ODER_KEINE });
const NUMMER = felder({ id: TEXT, phone_number: TEXT });
const BESTANDSNUMMER = felder({
  id: z.unknown(),
  phone_number: z.unknown(),
  connection_id: z.unknown(),
  purchased_at: z.unknown(),
  created_at: z.unknown(),
});

const sleep = (ms: number): Promise<void> => new Promise<void>((resolve) => stelleWecker(resolve, ms));

const ersteNummer = ([erste]: unknown[]): string => NUMMER.parse(erste ?? {}).phone_number;

async function trefferListe(res: Antwort): Promise<unknown[]> {
  const { data } = ANTWORT.parse(await antwortJson(res));
  return data ? EINTRAEGE.parse(data) : [];
}

async function resolveNumberId(e164: string): Promise<string> {
  for (let attempt = 0; attempt < RESOURCE_POLL_ATTEMPTS; attempt++) {
    const query = new URLSearchParams();
    query.set("filter[phone_number]", e164);
    const res = await anfrage(`${url(NUMBERS_PATH)}?${query.toString()}`, {
      headers: authHeaders(),
      fristMs: NUMMERN_LESEN_FRIST_MS,
    });
    await assertTelnyxOk(res, "resolveNumberId", INCLUDE_TELNYX_DETAIL);
    const eintraege = await trefferListe(res);
    const passend = eintraege.find((eintrag) => NUMMER.parse(eintrag).phone_number === e164);
    const { id } = NUMMER.parse(passend ?? eintraege[0]);
    if (id) return id;
    if (attempt < RESOURCE_POLL_ATTEMPTS - 1) await sleep(RESOURCE_POLL_INTERVAL_MS);
  }
  throw new Error("Telnyx orderNumber: phone_number-Ressource nicht aufloesbar (Order async pending)");
}

const alsFehler = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

function markiereOffen(err: unknown): Error & { bestellungOffen: boolean } {
  return Object.assign(alsFehler(err), { bestellungOffen: true });
}

const vorlaeufig = (status: number): boolean => status === HTTP_TOO_MANY_REQUESTS || status >= HTTP_SERVER_ERROR;

function providerPriceOf(costInformation: unknown): Preis | null {
  if (!costInformation) return null;
  const preis = PREIS.parse(costInformation);
  const currency = preis.currency.trim().toUpperCase();
  const upfrontMicroCents = parseDecimalToMicroCents(preis.upfront_cost);
  const monthlyMicroCents = parseDecimalToMicroCents(preis.monthly_cost);
  if (!currency || upfrontMicroCents === null || monthlyMicroCents === null) return null;
  return { upfrontMicroCents, monthlyMicroCents, currency };
}

function alsNummer(eintrag: unknown): { id: unknown; e164: unknown; connectionId: unknown; gekauftAm: unknown } {
  const nummer = BESTANDSNUMMER.parse(eintrag);
  return {
    id: nummer.id,
    e164: nummer.phone_number ?? null,
    connectionId: nummer.connection_id ?? null,
    gekauftAm: nummer.purchased_at ?? nummer.created_at ?? null,
  };
}

async function nummernSeiteLesen(seite: number): Promise<{ eintraege: unknown[]; seiten: number }> {
  const query = new URLSearchParams();
  query.set("page[size]", String(NUMMERN_SEITENGROESSE));
  query.set("page[number]", String(seite));
  const res = await anfrage(`${url(NUMBERS_PATH)}?${query.toString()}`, { headers: authHeaders(), fristMs: NUMMERN_LESEN_FRIST_MS });
  await assertTelnyxOk(res, "alleNummern", INCLUDE_TELNYX_DETAIL);
  const { data, meta } = ANTWORT.parse((await antwortJson(res)) ?? {});
  const liste = EINTRAEGE.safeParse(data);
  if (!liste.success) throw new Error("Telnyx alleNummern: Antwort ohne Liste");
  const { total_pages: seiten } = SEITENANGABE.parse(meta ?? {});
  if (typeof seiten !== "number" || !Number.isInteger(seiten)) throw new Error("Telnyx alleNummern: Antwort ohne Seitenzahl");
  return { eintraege: liste.data, seiten };
}

export const telnyxNumberProvisioning = {
  async searchNumbers({ countryCode, type, limit = DEFAULT_SEARCH_LIMIT }: Suche): Promise<{ e164: string; price?: Preis }[]> {
    assertKaufbaresLand(countryCode, "Telnyx searchNumbers");
    const query = new URLSearchParams();
    query.set("filter[country_code]", String(countryCode));
    query.append("filter[features][]", "voice");
    query.set("filter[limit]", String(limit));
    if (type) query.set("filter[phone_number_type]", type);
    const res = await anfrage(`${url(AVAILABLE_PATH)}?${query.toString()}`, {
      headers: authHeaders(),
      fristMs: NUMMERN_LESEN_FRIST_MS,
    });
    await assertTelnyxOk(res, "searchNumbers", SUCHE_FEHLER_MIT_STATUS);
    return (await trefferListe(res)).map((eintrag) => {
      const treffer = TREFFER.parse(eintrag);
      const price = providerPriceOf(treffer.cost_information);
      return { e164: treffer.phone_number, ...(price && { price }) };
    });
  },

  async orderNumber({ e164, connectionId, customerReference, freigabe }: Kauf): Promise<{ e164: string; providerNumberId: string }> {
    assertKaufbareRufnummer(e164, "Telnyx orderNumber");
    if (!customerReference) throw new Error("Telnyx orderNumber: customerReference fehlt");
    const body = {
      phone_numbers: [{ phone_number: e164, ...(freigabe && { requirement_group_id: freigabe }) }],
      customer_reference: customerReference,
      ...(connectionId && { connection_id: connectionId }),
    };
    const res = await anfrage(url(ORDERS_PATH), {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(body),
      fristMs: NUMMER_KAUFEN_FRIST_MS,
    }).catch((err: unknown) => {
      throw markiereOffen(err);
    });
    await assertTelnyxOk(res, "orderNumber", INCLUDE_TELNYX_DETAIL).catch((err: unknown) => {
      throw vorlaeufig(res.status) ? markiereOffen(err) : err;
    });
    const { data } = ANTWORT.parse(await antwortJson(res));
    const bestellung = BESTELLUNG.parse(data ?? {});
    if (bestellung.status === BESTELLSTATUS.GESCHEITERT)
      throw new Error("Telnyx orderNumber: Bestellung mit Status failure");
    const orderedE164 = ersteNummer(bestellung.phone_numbers) || e164;
    const providerNumberId = await resolveNumberId(orderedE164).catch((err: unknown) => {
      throw markiereOffen(err);
    });
    return { e164: orderedE164, providerNumberId };
  },

  async bestellungenZurReferenz(
    customerReference: string,
  ): Promise<{ status: string; e164: string | null; providerNumberId?: string }[]> {
    const query = new URLSearchParams();
    query.set("filter[customer_reference]", customerReference);
    const res = await anfrage(`${url(ORDERS_PATH)}?${query.toString()}`, {
      headers: authHeaders(),
      fristMs: NUMMERN_LESEN_FRIST_MS,
    });
    await assertTelnyxOk(res, "bestellungenZurReferenz", INCLUDE_TELNYX_DETAIL);
    const { data } = ANTWORT.parse(await antwortJson(res));
    const bestellungen = EINTRAEGE_ODER_KEINE.parse(data)
      .map((eintrag) => BESTELLUNG.parse(eintrag ?? {}))
      .filter((bestellung) => bestellung.customer_reference === customerReference);
    return Promise.all(
      bestellungen.map(async ({ status, phone_numbers: nummern }) => {
        const e164 = ersteNummer(nummern) || null;
        if (status !== BESTELLSTATUS.ERFOLG || !e164) return { status, e164 };
        return { status, e164, providerNumberId: await resolveNumberId(e164) };
      }),
    );
  },

  async alleNummern(): Promise<ReturnType<typeof alsNummer>[]> {
    const nummern: ReturnType<typeof alsNummer>[] = [];
    for (let seite = 1; seite <= NUMMERN_SEITEN_HOECHSTENS; seite++) {
      const { eintraege, seiten } = await nummernSeiteLesen(seite);
      nummern.push(...eintraege.map(alsNummer));
      if (seite >= seiten) return nummern;
    }
    throw new Error("Telnyx alleNummern: zu viele Seiten");
  },

  async releaseNumber(providerNumberId: string | null | undefined): Promise<void> {
    const res = await anfrage(`${url(NUMBERS_PATH)}/${String(providerNumberId)}`, {
      method: "DELETE",
      headers: authHeaders(),
      fristMs: NUMMER_FREIGEBEN_FRIST_MS,
    });
    await assertTelnyxOk(res, "releaseNumber", { ...INCLUDE_TELNYX_DETAIL, attachStatus: true });
  },
};
