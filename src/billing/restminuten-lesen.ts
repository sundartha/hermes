import { ELEVENLABS_HOECHSTDAUER_S, BOOTSTRAP_TENANT_ID, type GespeicherterAnruf, resolvePeriodStartIso } from "../begriffe/eingang.ts";
import { MS_PER_SECOND } from "../utils/eingang.ts";
import { gespraechsgrenzeS, kontingentFuerTarif, mitZusatzminuten, restminuten, restsekunden } from "./restminuten.ts";
import type { LaufenderAnruf } from "./restminuten.ts";
import type { MinutenJeTarif } from "../config.ts";

interface Abo {
  planSlug?: string | null | undefined;
  preisKennung?: string | null | undefined;
  currentPeriodStart?: number | null | undefined;
  currentPeriodEnd?: number | null | undefined;
}

export interface NutzungsSpeicher {
  gebuchteSprachminuten: (tenantId: string, abIso: string) => Promise<number>;
  activeCallsForSql: (tenantId: string) => Promise<readonly LaufenderAnruf[]> | readonly LaufenderAnruf[];
}

export interface RestminutenSpeicher extends NutzungsSpeicher {
  zusatzminuten: (tenantId: string, abIso: string) => Promise<number>;
  tenantSubscription: (tenantId: string) => Abo | Promise<Abo>;
}

interface LeseAuftrag {
  store: RestminutenSpeicher;
  minutenJeTarif: MinutenJeTarif;
  tenantId: string;
  jetztMs: number;
}

interface ZeitraumAuftrag {
  store: NutzungsSpeicher;
  tenantId: string;
  abIso: string;
  kontingent: number | undefined;
  jetztMs: number;
}

export async function restImZeitraum(
  { store, tenantId, abIso, kontingent, jetztMs }: ZeitraumAuftrag,
  rechne: typeof restminuten = restminuten,
): Promise<number> {
  const laufende = await store.activeCallsForSql(tenantId);
  const gebuchteMinuten = await store.gebuchteSprachminuten(tenantId, abIso);
  return rechne({ kontingent, gebuchteMinuten, laufende, jetztMs });
}

export async function gespraechLaeuft({ store, tenantId }: Pick<ZeitraumAuftrag, "store" | "tenantId">): Promise<boolean> {
  const aktive = await store.activeCallsForSql(tenantId);
  return aktive.some(({ answeredAt }) => answeredAt != null);
}

async function liesRestOderFehler(rechne: typeof restminuten, { store, minutenJeTarif, tenantId, jetztMs }: LeseAuftrag): Promise<number> {
  const abo = await store.tenantSubscription(tenantId);
  const periodenbeginn = resolvePeriodStartIso(abo);
  if (!periodenbeginn) return 0;
  const zusatzminuten = await store.zusatzminuten(tenantId, periodenbeginn);
  const kontingent = mitZusatzminuten(kontingentFuerTarif(minutenJeTarif, abo.planSlug, abo.preisKennung), zusatzminuten);
  return restImZeitraum({ store, tenantId, abIso: periodenbeginn, kontingent, jetztMs }, rechne);
}

async function liesRest(rechne: typeof restminuten, auftrag: LeseAuftrag): Promise<number> {
  try {
    return await liesRestOderFehler(rechne, auftrag);
  } catch (fehler) {
    console.error(`[restminuten] nicht lesbar tenant=${auftrag.tenantId}:`, Reflect.get(Object(fehler), "message"));
    return 0;
  }
}

export const liesRestminutenOderFehler = (auftrag: LeseAuftrag): Promise<number> => liesRestOderFehler(restminuten, auftrag);

export const liesRestminuten = (auftrag: LeseAuftrag): Promise<number> => liesRest(restminuten, auftrag);

export const liesRestsekunden = (auftrag: LeseAuftrag): Promise<number> => liesRest(restsekunden, auftrag);

type BegrenzterAnruf = Pick<GespeicherterAnruf, "id" | "tenantId" | "minutenfaktor">;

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

export async function verlaengereLaufendeAnrufe({ store, minutenJeTarif, tenantId, jetztMs }: Omit<LeseAuftrag, "store"> & { store: HoechstdauerSpeicher }): Promise<void> {
  const restS = await liesRestsekunden({ store, minutenJeTarif, tenantId, jetztMs });
  for (const { id, answeredAt, minutenfaktor } of await store.activeCallsForSql(tenantId)) {
    if (id === undefined || answeredAt == null) continue;
    const abgehobenMs = new Date(answeredAt).getTime();
    const bisherS = Math.floor((jetztMs - abgehobenMs) / MS_PER_SECOND);
    const dauerS = Math.min(bisherS + Math.floor(restS / minutenfaktor), ELEVENLABS_HOECHSTDAUER_S);
    await store.setzeHoechstdauerFrist?.({
      callId: id,
      tenantId,
      faelligAt: new Date(abgehobenMs + dauerS * MS_PER_SECOND).toISOString(),
      maxDurationS: dauerS,
    });
  }
}

export function abgehobenAtVon(ergebnis: unknown): string | null {
  const abgehobenAt: unknown = Reflect.get(Object(ergebnis), "answeredAt");
  return typeof abgehobenAt === "string" ? abgehobenAt : null;
}
