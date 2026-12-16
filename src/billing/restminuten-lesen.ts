import { voiceMinutesUsedSince } from "../store.js";
import { resolvePeriodStartIso } from "./period.ts";
import { kontingentFuerTarif, restminuten } from "./restminuten.ts";
import type { LaufenderAnruf } from "./restminuten.ts";
import type { MinutenJeTarif } from "../konfiguration/minuten-je-tarif.ts";

interface Abo {
  planSlug?: string | null | undefined;
  currentPeriodStart?: number | null | undefined;
  currentPeriodEnd?: number | null | undefined;
}

export interface RestminutenSpeicher {
  tenantSubscription: (tenantId: string) => Abo;
  nutzungsereignisseNachladen?: ((tenantId: string, optionen: { abIso: string }) => unknown) | undefined;
  activeCallsForSql: (tenantId: string) => Promise<readonly LaufenderAnruf[]> | readonly LaufenderAnruf[];
  load: () => unknown;
}

interface LeseAuftrag {
  store: RestminutenSpeicher;
  minutenJeTarif: MinutenJeTarif;
  tenantId: string;
  jetztMs: number;
}

export async function liesRestminuten({ store, minutenJeTarif, tenantId, jetztMs }: LeseAuftrag): Promise<number> {
  try {
    const abo = store.tenantSubscription(tenantId);
    const periodenbeginn = resolvePeriodStartIso(abo);
    if (!periodenbeginn) return 0;
    const gelesen = await store.nutzungsereignisseNachladen?.(tenantId, { abIso: periodenbeginn });
    if (gelesen === false) return 0;
    const laufende = await store.activeCallsForSql(tenantId);
    return restminuten({
      kontingent: kontingentFuerTarif(minutenJeTarif, abo.planSlug),
      gebuchteMinuten: Number(voiceMinutesUsedSince(store.load(), tenantId, periodenbeginn)),
      laufende,
      jetztMs,
    });
  } catch (fehler) {
    console.error(`[restminuten] nicht lesbar tenant=${tenantId}:`, Reflect.get(Object(fehler), "message"));
    return 0;
  }
}
