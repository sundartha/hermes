import { resolvePeriodStartIso } from "../begriffe/eingang.ts";
import type { MinutenJeTarif } from "../config.ts";
import type { MinutenpaketSpeicher } from "../store/minutenpaket-sql.ts";
import { MS_PER_SECOND, jetztMs } from "../utils/eingang.ts";
import { kontingentFuerTarif, laufendeMinuten } from "./restminuten.ts";
import type { RestminutenSpeicher } from "./restminuten-lesen.ts";

interface AboStand {
  subscriptionId?: string | null | undefined;
  planSlug?: string | null | undefined;
  preisKennung?: string | null | undefined;
  currentPeriodStart?: number | null | undefined;
  currentPeriodEnd?: number | null | undefined;
}

export type RestSpeicher = Pick<MinutenpaketSpeicher, "paketrestMitnehmen"> & Pick<RestminutenSpeicher, "gebuchteSprachminuten" | "activeCallsForSql">;

interface Dienste {
  store: RestSpeicher;
  config: { billing: { minutenJeTarif: MinutenJeTarif } };
}

interface Wechsel {
  tenant: string;
  davor: AboStand;
  zustand: { aboKennung: string | null; currentPeriodStart: number | null };
}

function vorzeitigNeuerZeitraum({ davor, zustand }: Wechsel): { altAbIso: string; neuAbIso: string } | null {
  const altAbIso = resolvePeriodStartIso(davor);
  const { currentPeriodStart: neu, aboKennung } = zustand;
  if (altAbIso === null || neu === null || davor.currentPeriodEnd == null || aboKennung !== davor.subscriptionId) return null;
  const vorzeitig = neu * MS_PER_SECOND > Date.parse(altAbIso) && neu < davor.currentPeriodEnd;
  return vorzeitig ? { altAbIso, neuAbIso: new Date(neu * MS_PER_SECOND).toISOString() } : null;
}

export async function paketrestMitnehmen({ store, config }: Dienste, wechsel: Wechsel): Promise<void> {
  const zeitraum = vorzeitigNeuerZeitraum(wechsel);
  if (!zeitraum) return;
  const { tenant, davor } = wechsel;
  const seitAltemBeginn = await store.gebuchteSprachminuten(tenant, zeitraum.altAbIso);
  const seitNeuemBeginn = await store.gebuchteSprachminuten(tenant, zeitraum.neuAbIso);
  const laufende = await store.activeCallsForSql(tenant);
  await store.paketrestMitnehmen(tenant, {
    ...zeitraum,
    kontingent: kontingentFuerTarif(config.billing.minutenJeTarif, davor.planSlug, davor.preisKennung) ?? 0,
    verbraucht: seitAltemBeginn - seitNeuemBeginn + laufendeMinuten(laufende, jetztMs()),
  });
}
