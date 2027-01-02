import { z } from "zod";
import type { MinutenJeTarif } from "../config.ts";
import type { BestelltesPaket, GespeicherterKunde, KundenAbo, MinutenpaketSpeicher } from "../begriffe/eingang.ts";
import { MS_PER_HOUR, MS_PER_SECOND, jetztDatum } from "../utils/eingang.ts";
import type { KundenmailAuftrag } from "./kundenmail-ablage.ts";
import { befundAus, type RechnungsBefund } from "./rechnung-ergebnis.ts";
import { verlaengereLaufendeAnrufe } from "./restminuten-lesen.ts";

const ENTWURF = z.object({ status: z.literal("draft") });
const NIE_BEZAHLT = z.object({ status: z.literal("open"), payments: z.object({ data: z.tuple([]) }) });
const AUFGEGEBEN = z.object({ status: z.literal("uncollectible") });

export type PaketBefund = RechnungsBefund | { art: "entwurf" };

export type GutschriftSpeicher = Parameters<typeof verlaengereLaufendeAnrufe>[0]["store"] &
  Omit<MinutenpaketSpeicher, "zusatzminuten" | "paketrestMitnehmen"> & { kundenmailVormerken: (auftrag: KundenmailAuftrag) => Promise<unknown> };

export interface GutschriftDienste {
  store: GutschriftSpeicher;
  billing: { retrieveInvoice: (invoiceId: string) => Promise<unknown>; voidInvoice: (invoiceId: string) => Promise<unknown> };
  config: { billing: { minutenJeTarif: MinutenJeTarif } };
}

export interface Paketkunde extends Pick<KundenAbo, "currentPeriodEnd"> {
  tenant: GespeicherterKunde["id"];
}

export function paketBefundAus(rechnung: unknown): PaketBefund {
  if (ENTWURF.safeParse(rechnung).success) return { art: "entwurf" };
  if (AUFGEGEBEN.safeParse(rechnung).success) return { art: "storniert" };
  return NIE_BEZAHLT.safeParse(rechnung).success ? { art: "abgelehnt" } : befundAus(rechnung);
}

export async function paketStornieren(
  { store, billing }: Pick<GutschriftDienste, "store" | "billing">,
  tenant: string,
  { rechnung, befund }: { rechnung: string; befund: PaketBefund },
): Promise<void> {
  if (befund.art === "abgelehnt" || befund.art === "freigabe") await billing.voidInvoice(rechnung);
  await store.minutenpaketStornieren(tenant, rechnung, jetztDatum());
}

async function laufendeVerlaengern({ store, config }: GutschriftDienste, tenant: string, jetzt: Date): Promise<void> {
  try {
    const { minutenJeTarif } = config.billing;
    await verlaengereLaufendeAnrufe({ store, minutenJeTarif, tenantId: tenant, jetztMs: jetzt.getTime() });
  } catch (err) {
    console.error(`[minutenpaket] laufende Anrufe nicht verlaengert tenant=${tenant}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function paketGutschreiben(
  dienste: GutschriftDienste,
  { tenant, currentPeriodEnd }: Paketkunde,
  { rechnung, minuten, preisCents, sprache }: BestelltesPaket,
): Promise<void> {
  if (currentPeriodEnd === null) throw new Error(`Minutenpaket ohne Abrechnungsmonat rechnung=${rechnung}`);
  const jetzt = jetztDatum();
  await dienste.store.kundenmailVormerken({
    anlass: "minutenpaket",
    tenantId: tenant,
    aboKennung: rechnung,
    sprache,
    planSlug: null,
    vertragsschlussAt: jetzt,
    daten: { minuten, preisCents, gueltigBis: new Date(currentPeriodEnd * MS_PER_SECOND).toISOString() },
    freigeben: true,
    jetzt,
  });
  if (await dienste.store.minutenpaketGutschreiben(tenant, rechnung, jetzt)) await laufendeVerlaengern(dienste, tenant, jetzt);
}

async function paketNachfuehren(dienste: GutschriftDienste, kunde: Paketkunde, paket: BestelltesPaket): Promise<void> {
  const befund = paketBefundAus(await dienste.billing.retrieveInvoice(paket.rechnung));
  if (befund.art === "bezahlt") return paketGutschreiben(dienste, kunde, paket);
  const liegengeblieben = jetztDatum().getTime() - paket.bestelltAt.getTime() > MS_PER_HOUR;
  if (befund.art !== "laeuft" && liegengeblieben) await paketStornieren(dienste, kunde.tenant, { rechnung: paket.rechnung, befund });
}

export async function offenePaketeNachfuehren(dienste: GutschriftDienste, kunde: Paketkunde): Promise<void> {
  for (const paket of await dienste.store.offeneMinutenpakete(kunde.tenant)) {
    try {
      await paketNachfuehren(dienste, kunde, paket);
    } catch (err) {
      console.error(`[minutenpaket] nicht nachgefuehrt tenant=${kunde.tenant} rechnung=${paket.rechnung}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
