import { ELEVENLABS_HOECHSTDAUER_S, BOOTSTRAP_TENANT_ID, resolvePeriodStartIso } from "../begriffe/eingang.ts";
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

async function liesRestOderFehler(rechne: typeof restminuten, { store, minutenJeTarif, tenantId, jetztMs }: LeseAuftrag): Promise<number> {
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

async function grenzeS(lies: typeof liesRestminuten, { store, minutenJeTarif, call, jetztMs }: GrenzAuftrag): Promise<number> {
  const betreiber = call.tenantId === BOOTSTRAP_TENANT_ID;
  const rest = betreiber ? 0 : await lies({ store, minutenJeTarif, tenantId: call.tenantId, jetztMs });
  return gespraechsgrenzeS({ betreiber, restminuten: rest, minutenfaktor: call.minutenfaktor });
}

const liesRestminutenOderFehler = (auftrag: LeseAuftrag): Promise<number> => liesRestOderFehler(restminuten, auftrag);

export const liesGespraechsgrenzeS = (auftrag: GrenzAuftrag): Promise<number> => grenzeS(liesRestminutenOderFehler, auftrag);

async function setzeGrenzeAbAbheben(lies: typeof liesRestminuten, { store, minutenJeTarif, call, abgehobenAt }: HoechstdauerAuftrag): Promise<number> {
  const abgehobenMs = Date.parse(abgehobenAt);
  const dauerS = await grenzeS(lies, { store, minutenJeTarif, call, jetztMs: abgehobenMs });
  if (dauerS <= 0) return 0;
  await store.setzeHoechstdauerFrist?.({
    callId: call.id,
    tenantId: call.tenantId,
    faelligAt: new Date(abgehobenMs + dauerS * MS_PER_SECOND).toISOString(),
    maxDurationS: dauerS,
  });
  return dauerS;
}

export const setzeHoechstdauerAbAbheben = (auftrag: HoechstdauerAuftrag): Promise<number> => setzeGrenzeAbAbheben(liesRestminuten, auftrag);

export const setzeHoechstdauerOderFehler = (auftrag: HoechstdauerAuftrag): Promise<number> => setzeGrenzeAbAbheben(liesRestminutenOderFehler, auftrag);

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
