import {
  ELEVENLABS_HOECHSTDAUER_S,
  BOOTSTRAP_TENANT_ID,
  resolvePeriodStartIso,
} from "../begriffe/eingang.ts";
import { MS_PER_MINUTE, MS_PER_SECOND } from "../utils/eingang.ts";
import { kontingentFuerTarif, mitZusatzminuten, restminuten, restsekunden } from "./restminuten.ts";
import type { LaufenderAnruf } from "./restminuten.ts";
import type { MinutenJeTarif } from "../config.ts";

interface Abo {
  planSlug?: string | null | undefined;
  preisKennung?: string | null | undefined;
  currentPeriodStart?: number | null | undefined;
  currentPeriodEnd?: number | null | undefined;
}

export interface RestminutenSpeicher {
  tenantSubscription: (tenantId: string) => Abo | Promise<Abo>;
  gebuchteSprachminuten: (tenantId: string, abIso: string) => Promise<number>;
  zusatzminuten: (tenantId: string, abIso: string) => Promise<number>;
  activeCallsForSql: (tenantId: string) => Promise<readonly LaufenderAnruf[]> | readonly LaufenderAnruf[];
}

interface LeseAuftrag {
  store: RestminutenSpeicher;
  minutenJeTarif: MinutenJeTarif;
  tenantId: string;
  jetztMs: number;
}

async function liesRest(rechne: typeof restminuten, { store, minutenJeTarif, tenantId, jetztMs }: LeseAuftrag): Promise<number> {
  try {
    const abo = await store.tenantSubscription(tenantId);
    const periodenbeginn = resolvePeriodStartIso(abo);
    if (!periodenbeginn) return 0;
    const laufende = await store.activeCallsForSql(tenantId);
    const gebuchteMinuten = await store.gebuchteSprachminuten(tenantId, periodenbeginn);
    const zusatzminuten = await store.zusatzminuten(tenantId, periodenbeginn);
    return rechne({
      kontingent: mitZusatzminuten(kontingentFuerTarif(minutenJeTarif, abo.planSlug, abo.preisKennung), zusatzminuten),
      gebuchteMinuten,
      laufende,
      jetztMs,
    });
  } catch (fehler) {
    console.error(`[restminuten] nicht lesbar tenant=${tenantId}:`, Reflect.get(Object(fehler), "message"));
    return 0;
  }
}

export const liesRestminuten = (auftrag: LeseAuftrag): Promise<number> => liesRest(restminuten, auftrag);

export const liesRestsekunden = (auftrag: LeseAuftrag): Promise<number> => liesRest(restsekunden, auftrag);

interface AbgehobenerAnruf {
  id: string;
  tenantId: string;
}

interface HoechstdauerSpeicher extends RestminutenSpeicher {
  setzeHoechstdauerFrist?: (frist: { callId: string; tenantId: string; faelligAt: string; maxDurationS: number }) => Promise<unknown>;
}

interface HoechstdauerAuftrag {
  store: HoechstdauerSpeicher;
  minutenJeTarif: MinutenJeTarif;
  call: AbgehobenerAnruf;
  abgehobenAt: string;
}

export async function setzeHoechstdauerAbAbheben({ store, minutenJeTarif, call, abgehobenAt }: HoechstdauerAuftrag): Promise<number> {
  const abgehobenMs = Date.parse(abgehobenAt);
  const dauerS =
    call.tenantId === BOOTSTRAP_TENANT_ID
      ? ELEVENLABS_HOECHSTDAUER_S
      : ((await liesRestminuten({ store, minutenJeTarif, tenantId: call.tenantId, jetztMs: abgehobenMs })) * MS_PER_MINUTE) / MS_PER_SECOND;
  if (dauerS <= 0) return 0;
  await store.setzeHoechstdauerFrist?.({
    callId: call.id,
    tenantId: call.tenantId,
    faelligAt: new Date(abgehobenMs + dauerS * MS_PER_SECOND).toISOString(),
    maxDurationS: dauerS,
  });
  return dauerS;
}

export async function verlaengereLaufendeAnrufe({ store, minutenJeTarif, tenantId, jetztMs }: Omit<LeseAuftrag, "store"> & { store: HoechstdauerSpeicher }): Promise<void> {
  const restS = await liesRestsekunden({ store, minutenJeTarif, tenantId, jetztMs });
  for (const { id, answeredAt } of await store.activeCallsForSql(tenantId)) {
    if (id === undefined || answeredAt == null) continue;
    const bisherS = Math.floor((jetztMs - new Date(answeredAt).getTime()) / MS_PER_SECOND);
    await store.setzeHoechstdauerFrist?.({
      callId: id,
      tenantId,
      faelligAt: new Date(jetztMs + restS * MS_PER_SECOND).toISOString(),
      maxDurationS: bisherS + restS,
    });
  }
}

export function abgehobenAtVon(ergebnis: unknown): string | null {
  const abgehobenAt: unknown = Reflect.get(Object(ergebnis), "answeredAt");
  return typeof abgehobenAt === "string" ? abgehobenAt : null;
}
