import { z } from "zod";
import { MINUTENPAKETE, KUNDENZUSTAND, type BestelltesPaket, type Minutenpaket } from "../begriffe/eingang.ts";
import { fehler, ok, jetztDatum, type Ergebnis } from "../utils/eingang.ts";
import { zahlungsmittelVon, type LaufendesAbo } from "./abo-lage.ts";
import { gebuchtesAbo, type AboLeser } from "./abo-stand.ts";
import { nacheinanderJeSchluessel, type SperreStore } from "./abrechnungs-sperre.ts";
import { paketeKaufbar, preisDesPakets, type PaketKonfiguration } from "./minutenpaket-angebot.ts";
import { paketBefundAus, paketGutschreiben, paketStornieren, type GutschriftDienste, type PaketBefund, type Paketkunde } from "./minutenpaket-gutschrift.ts";
import { rechnungBezahlen, zahlungAbschliessen, type RechnungsZahler } from "./rechnung-bezahlen.ts";
import { unbestaetigteZahlung, ZAHLUNG_GESCHEITERT } from "./rechnung-ergebnis.ts";
import type { EinmalRechnung } from "./stripe.ts";

const NICHT_KAUFBAR = "packs_unavailable";
const ABO_NICHT_AKTIV = "subscription_inactive";
const ABO_GEKUENDIGT = "cancellation_pending";
const OHNE_ZAHLUNGSMITTEL = "payment_method_missing";
const PREIS_WEICHT_AB = "price_mismatch";
const ANDERES_PAKET = "order_mismatch";
const NICHT_VERFUEGBAR = "billing_unavailable";

const BETRAG = z.object({ total: z.number().int(), currency: z.string() });

export interface PaketAuftrag {
  paket: Minutenpaket["slug"];
  auftrag: string;
  sprache: "de" | "en";
  zustimmungWortlaut: string;
}

export type PaketErgebnis = Ergebnis<
  { status: "done"; minutes: number } | { status: "processing" } | { status: "requires_action"; clientSecret: string; publishableKey: string }
>;

export interface PaketBilling extends AboLeser, RechnungsZahler {
  voidInvoice: (invoiceId: string) => Promise<unknown>;
  createOneTimeInvoice: (rechnung: EinmalRechnung) => Promise<string>;
  addInvoiceItem: (posten: { kunde: string; rechnung: string; preis: string; schluessel: string }) => Promise<unknown>;
  finalizeInvoice: (invoiceId: string) => Promise<unknown>;
}

export interface PaketDienste extends GutschriftDienste {
  store: GutschriftDienste["store"] & SperreStore;
  billing: PaketBilling;
  config: GutschriftDienste["config"] & PaketKonfiguration & Parameters<typeof gebuchtesAbo>[0]["config"];
}

interface Kasse {
  dienste: PaketDienste;
  kunde: Paketkunde & { stripeKunde: string };
  laufend: LaufendesAbo;
}

const paketZu = (slug: string): Minutenpaket | undefined => MINUTENPAKETE.find((paket) => paket.slug === slug);

async function ausgang({ dienste, kunde }: Kasse, bestellt: BestelltesPaket, befund: PaketBefund): Promise<PaketErgebnis> {
  if (befund.art === "bezahlt") {
    await paketGutschreiben(dienste, kunde, bestellt);
    return ok({ status: "done", minutes: bestellt.minuten });
  }
  if (befund.art === "laeuft") return ok({ status: "processing" });
  if (befund.art === "freigabe") {
    return ok({ status: "requires_action", clientSecret: befund.clientSecret, publishableKey: dienste.config.billing.stripePublishableKey });
  }
  await paketStornieren(dienste, kunde.tenant, { rechnung: bestellt.rechnung, befund });
  return fehler(ZAHLUNG_GESCHEITERT);
}

async function berechnenUndBezahlen(kasse: Kasse, bestellt: BestelltesPaket): Promise<PaketErgebnis> {
  const { dienste, kunde, laufend } = kasse;
  const { billing, config } = dienste;
  const { rechnung, auftrag } = bestellt;
  const paket = paketZu(bestellt.paket);
  const mittel = zahlungsmittelVon(laufend.abo);
  if (!paket) return fehler(NICHT_KAUFBAR);
  if (!mittel) return fehler(OHNE_ZAHLUNGSMITTEL);
  await billing.addInvoiceItem({
    kunde: kunde.stripeKunde,
    rechnung,
    preis: preisDesPakets(paket.slug, config),
    schluessel: `minutenpaket-posten:${kunde.tenant}:${auftrag}`,
  });
  await billing.finalizeInvoice(rechnung);
  const gestellt = await billing.retrieveInvoice(rechnung);
  const { total, currency } = BETRAG.parse(gestellt);
  if (total !== bestellt.preisCents || currency !== paket.currency) {
    console.error(`[minutenpaket] Preis bei Stripe weicht vom Katalog ab paket=${paket.slug} stripe=${String(total)} ${currency} katalog=${String(bestellt.preisCents)} ${paket.currency}`);
    await paketStornieren(dienste, kunde.tenant, { rechnung, befund: paketBefundAus(gestellt) });
    return fehler(PREIS_WEICHT_AB);
  }
  return ausgang(kasse, bestellt, await rechnungBezahlen({ tenant: kunde.tenant, billing }, rechnung, mittel.id));
}

async function fortsetzen(kasse: Kasse, bestellt: BestelltesPaket): Promise<PaketErgebnis> {
  if (bestellt.bezahltAt) return ok({ status: "done", minutes: bestellt.minuten });
  if (bestellt.storniertAt) return fehler(ZAHLUNG_GESCHEITERT);
  const { dienste: { billing }, kunde: { tenant } } = kasse;
  const gelesen = await billing.retrieveInvoice(bestellt.rechnung);
  const befund = paketBefundAus(gelesen);
  if (befund.art === "entwurf") return berechnenUndBezahlen(kasse, bestellt);
  if (befund.art === "abgelehnt" && unbestaetigteZahlung(gelesen)) return ausgang(kasse, bestellt, await zahlungAbschliessen({ tenant, billing }, bestellt.rechnung));
  return ausgang(kasse, bestellt, befund);
}

async function fruehereBestellungen(kasse: Kasse): Promise<PaketErgebnis | null> {
  const { dienste, kunde } = kasse;
  for (const bestellt of await dienste.store.offeneMinutenpakete(kunde.tenant)) {
    const befund = paketBefundAus(await dienste.billing.retrieveInvoice(bestellt.rechnung));
    if (befund.art === "bezahlt" || befund.art === "laeuft") return ausgang(kasse, bestellt, befund);
    await paketStornieren(dienste, kunde.tenant, { rechnung: bestellt.rechnung, befund });
  }
  return null;
}

function hindernis({ stand, abo }: LaufendesAbo): string | null {
  if (stand.ergebnis !== KUNDENZUSTAND.AKTIV) return ABO_NICHT_AKTIV;
  if (stand.kuendigungVorgemerkt) return ABO_GEKUENDIGT;
  return zahlungsmittelVon(abo) ? null : OHNE_ZAHLUNGSMITTEL;
}

async function neuBestellen(kasse: Kasse, { paket: slug, auftrag, sprache, zustimmungWortlaut }: PaketAuftrag): Promise<PaketErgebnis> {
  const { dienste, kunde, laufend } = kasse;
  const paket = paketZu(slug);
  if (!paket || !paketeKaufbar(dienste.config)) return fehler(NICHT_KAUFBAR);
  const grund = hindernis(laufend);
  if (grund) return fehler(grund);
  const frueher = await fruehereBestellungen(kasse);
  if (frueher) return frueher;
  const rechnung = await dienste.billing.createOneTimeInvoice({
    kunde: kunde.stripeKunde,
    merkmale: { tenant_ref: kunde.tenant, minutenpaket: slug, auftrag },
    mitSteuer: laufend.abo.automatic_tax.enabled,
    schluessel: `minutenpaket:${kunde.tenant}:${auftrag}`,
  });
  const bestellt = { rechnung, auftrag, paket: slug, minuten: paket.minutes, preisCents: paket.amountCents, sprache, bestelltAt: jetztDatum() };
  await dienste.store.minutenpaketAnlegen(kunde.tenant, { ...bestellt, zustimmungWortlaut });
  return berechnenUndBezahlen(kasse, { ...bestellt, bezahltAt: null, storniertAt: null });
}

async function kaufen(dienste: PaketDienste, { tenant, customerId }: { tenant: string; customerId: string | null | undefined }, auftrag: PaketAuftrag): Promise<PaketErgebnis> {
  const gelesen = await gebuchtesAbo({ billing: dienste.billing, config: dienste.config, customerId });
  if (!gelesen.ok) return gelesen;
  const { kunde: stripeKunde, ...laufend } = gelesen.wert;
  const { currentPeriodEnd } = laufend.stand;
  const kasse = { dienste, kunde: { tenant, stripeKunde, currentPeriodEnd }, laufend };
  const bestellt = await dienste.store.minutenpaketZumAuftrag(tenant, auftrag.auftrag);
  if (!bestellt) return neuBestellen(kasse, auftrag);
  return bestellt.paket === auftrag.paket ? fortsetzen(kasse, bestellt) : fehler(ANDERES_PAKET);
}

export async function minutenpaketKaufen(
  auftrag: PaketAuftrag,
  { tenant, customerId, dienste, melde }: { tenant: string; customerId: string | null | undefined; dienste: PaketDienste; melde: (ausgang: string) => void },
): Promise<PaketErgebnis> {
  let ergebnis: PaketErgebnis | null = null;
  try {
    ergebnis = await nacheinanderJeSchluessel(dienste.store, `abo-auftrag:${tenant}`, () => kaufen(dienste, { tenant, customerId }, auftrag));
    return ergebnis;
  } finally {
    melde(ergebnis === null ? NICHT_VERFUEGBAR : ergebnis.ok ? ergebnis.wert.status : ergebnis.fehler);
  }
}
