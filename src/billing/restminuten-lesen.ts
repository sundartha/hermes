import {
  ELEVENLABS_HOECHSTDAUER_S,
  BOOTSTRAP_TENANT_ID,
  resolvePeriodStartIso,
} from "../begriffe/eingang.ts";
import { MS_PER_MINUTE, MS_PER_SECOND } from "../utils/eingang.ts";
import { kontingentFuerTarif, restminuten, restsekunden } from "./restminuten.ts";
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
    return rechne({
      kontingent: kontingentFuerTarif(minutenJeTarif, abo.planSlug, abo.preisKennung),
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
  minutenfaktor: number;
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

async function dauerAusRestminutenS({ store, minutenJeTarif, call }: HoechstdauerAuftrag, jetztMs: number): Promise<number> {
  const rest = await liesRestminuten({ store, minutenJeTarif, tenantId: call.tenantId, jetztMs });
  return (Math.floor(rest / call.minutenfaktor) * MS_PER_MINUTE) / MS_PER_SECOND;
}

export async function setzeHoechstdauerAbAbheben(auftrag: HoechstdauerAuftrag): Promise<number> {
  const { store, call } = auftrag;
  const abgehobenMs = Date.parse(auftrag.abgehobenAt);
  const dauerS = call.tenantId === BOOTSTRAP_TENANT_ID ? ELEVENLABS_HOECHSTDAUER_S : await dauerAusRestminutenS(auftrag, abgehobenMs);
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
