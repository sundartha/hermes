import { BOOTSTRAP_TENANT_ID, resolvePeriodStartIso } from "../begriffe/eingang.ts";
import { MS_PER_SECOND } from "../utils/eingang.ts";
import { gespraechsgrenzeS, kontingentFuerTarif, restminuten, restsekunden } from "./restminuten.ts";
import type { LaufenderAnruf } from "./restminuten.ts";
import type { MinutenJeTarif } from "../config.ts";

interface Abo {
  planSlug?: string | null | undefined;
  currentPeriodStart?: number | null | undefined;
  currentPeriodEnd?: number | null | undefined;
}

export interface RestminutenSpeicher {
  tenantSubscription: (tenantId: string) => Abo | Promise<Abo>;
  gebuchteSprachminuten: (tenantId: string, abIso: string) => Promise<number>;
  activeCallsForSql: (tenantId: string) => Promise<readonly LaufenderAnruf[]> | readonly LaufenderAnruf[];
}

interface LeseAuftrag {
  store: RestminutenSpeicher;
  minutenJeTarif: MinutenJeTarif;
  tenantId: string;
  jetztMs: number;
}

async function liesRestOderFehler(rechne: typeof restminuten, { store, minutenJeTarif, tenantId, jetztMs }: LeseAuftrag): Promise<number> {
  const abo = await store.tenantSubscription(tenantId);
  const periodenbeginn = resolvePeriodStartIso(abo);
  if (!periodenbeginn) return 0;
  const laufende = await store.activeCallsForSql(tenantId);
  const gebuchteMinuten = await store.gebuchteSprachminuten(tenantId, periodenbeginn);
  return rechne({
    kontingent: kontingentFuerTarif(minutenJeTarif, abo.planSlug),
    gebuchteMinuten,
    laufende,
    jetztMs,
  });
}

async function liesRest(rechne: typeof restminuten, auftrag: LeseAuftrag): Promise<number> {
  try {
    return await liesRestOderFehler(rechne, auftrag);
  } catch (fehler) {
    console.error(`[restminuten] nicht lesbar tenant=${auftrag.tenantId}:`, Reflect.get(Object(fehler), "message"));
    return 0;
  }
}

export const liesRestminuten = (auftrag: LeseAuftrag): Promise<number> => liesRest(restminuten, auftrag);

export const liesRestsekunden = (auftrag: LeseAuftrag): Promise<number> => liesRest(restsekunden, auftrag);

interface BegrenzterAnruf {
  id: string;
  tenantId: string;
  minutenfaktor: number;
}

interface GrenzAuftrag {
  store: RestminutenSpeicher;
  minutenJeTarif: MinutenJeTarif;
  call: Omit<BegrenzterAnruf, "id">;
  jetztMs: number;
}

export interface HoechstdauerSpeicher extends RestminutenSpeicher {
  setzeHoechstdauerFrist?: (frist: { callId: string; tenantId: string; faelligAt: string; maxDurationS: number }) => Promise<unknown>;
}

interface HoechstdauerAuftrag {
  store: HoechstdauerSpeicher;
  minutenJeTarif: MinutenJeTarif;
  call: BegrenzterAnruf;
  abgehobenAt: string;
}

export async function liesGespraechsgrenzeS({ store, minutenJeTarif, call, jetztMs }: GrenzAuftrag): Promise<number> {
  const betreiber = call.tenantId === BOOTSTRAP_TENANT_ID;
  const rest = betreiber ? 0 : await liesRestOderFehler(restminuten, { store, minutenJeTarif, tenantId: call.tenantId, jetztMs });
  return gespraechsgrenzeS({ betreiber, restminuten: rest, minutenfaktor: call.minutenfaktor });
}

export async function setzeHoechstdauerOderFehler({ store, minutenJeTarif, call, abgehobenAt }: HoechstdauerAuftrag): Promise<number> {
  const abgehobenMs = Date.parse(abgehobenAt);
  const dauerS = await liesGespraechsgrenzeS({ store, minutenJeTarif, call, jetztMs: abgehobenMs });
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
