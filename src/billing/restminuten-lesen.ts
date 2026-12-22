import { ELEVENLABS_HOECHSTDAUER_S } from "../begriffe/anrufe.ts";
import { USAGE_EVENT_KIND } from "../begriffe/abrechnung.ts";
import { BOOTSTRAP_TENANT_ID } from "../begriffe/mandant.ts";
import { MS_PER_MINUTE, MS_PER_SECOND } from "../utils/timer.ts";
import { resolvePeriodStartIso } from "../begriffe/period.ts";
import { kontingentFuerTarif, restminuten, restsekunden } from "./restminuten.ts";
import type { LaufenderAnruf } from "./restminuten.ts";
import type { MinutenJeTarif } from "../konfiguration/minuten-je-tarif.ts";

interface AngenommeneMinute {
  id: string;
  quantity: number;
}

interface Abo {
  planSlug?: string | null | undefined;
  currentPeriodStart?: number | null | undefined;
  currentPeriodEnd?: number | null | undefined;
}

export interface RestminutenSpeicher {
  tenantSubscription: (tenantId: string) => Abo;
  gebuchteSprachminuten: (tenantId: string, abIso: string, angenommen?: readonly AngenommeneMinute[]) => Promise<number>;
  activeCallsForSql: (tenantId: string) => Promise<readonly LaufenderAnruf[]> | readonly LaufenderAnruf[];
  load?: (() => unknown) | undefined;
}

interface LeseAuftrag {
  store: RestminutenSpeicher;
  minutenJeTarif: MinutenJeTarif;
  tenantId: string;
  jetztMs: number;
}

function angenommeneMinuten(store: RestminutenSpeicher, tenantId: string, abIso: string): AngenommeneMinute[] {
  const ereignisse: unknown = Reflect.get(Object(store.load?.()), "usageEvents");
  if (!Array.isArray(ereignisse)) return [];
  const angenommen: AngenommeneMinute[] = [];
  for (const ereignis of Array.from<unknown>(ereignisse)) {
    const lies = (feld: string): unknown => Reflect.get(Object(ereignis), feld);
    const occurredAt = lies("occurredAt");
    if (lies("kind") !== USAGE_EVENT_KIND.VOICE_MINUTE || lies("tenantId") !== tenantId) continue;
    if (typeof occurredAt !== "string" || occurredAt < abIso) continue;
    angenommen.push({ id: String(lies("id")), quantity: Number(lies("quantity")) });
  }
  return angenommen;
}

async function liesRest(rechne: typeof restminuten, { store, minutenJeTarif, tenantId, jetztMs }: LeseAuftrag): Promise<number> {
  try {
    const abo = store.tenantSubscription(tenantId);
    const periodenbeginn = resolvePeriodStartIso(abo);
    if (!periodenbeginn) return 0;
    const laufende = await store.activeCallsForSql(tenantId);
    const gebuchteMinuten = await store.gebuchteSprachminuten(tenantId, periodenbeginn, angenommeneMinuten(store, tenantId, periodenbeginn));
    return rechne({
      kontingent: kontingentFuerTarif(minutenJeTarif, abo.planSlug),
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

export function abgehobenAtVon(ergebnis: unknown): string | null {
  const abgehobenAt: unknown = Reflect.get(Object(ergebnis), "answeredAt");
  return typeof abgehobenAt === "string" ? abgehobenAt : null;
}
