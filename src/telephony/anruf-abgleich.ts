import { ZOMBIE_ALTER_MS } from "./call-lifecycle.ts";
import { beendeAnruf } from "./anruf-abschluss.ts";
import type { Abschlusswege, Endespeicher } from "./anruf-abschluss.ts";
import { ANRUF_AKTIV } from "../begriffe/anruf-zustand.ts";
import { MS_PER_SECOND } from "../utils/timer.ts";
import { jetztMs } from "../utils/zeitquelle.ts";

const GESPRAECH_FERTIG = "done";

interface AktiverAnruf {
  id: string;
  status?: string;
  startedAt?: string | null;
  answeredAt?: string | null;
  elevenlabsConversationId?: string | null;
}

interface Gespraech {
  status?: string;
  metadata?: { call_duration_secs?: unknown };
}

interface Logger {
  warn: (message: string) => void;
}

interface AnrufAbgleichAbhaengigkeiten<Fertig, Speicher extends Endespeicher & { aktiveAnrufeAlle: () => Promise<AktiverAnruf[]> }> {
  wege: Abschlusswege<Fertig, Speicher>;
  leseGespraech: (kennung: string) => Promise<Gespraech | null | undefined>;
  logger: Logger;
}

const fehlertext = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function dauerSekunden(gespraech: Gespraech | null | undefined): number | null {
  if (gespraech?.status !== GESPRAECH_FERTIG) return null;
  const dauer = gespraech.metadata?.call_duration_secs;
  return typeof dauer === "number" && Number.isFinite(dauer) && dauer >= 0 ? dauer : null;
}

function istAltGenug(anruf: AktiverAnruf): boolean {
  const beginn = Date.parse(String(anruf.startedAt));
  return Number.isFinite(beginn) && jetztMs() - beginn >= ZOMBIE_ALTER_MS;
}

function endeZeitpunkt(anruf: AktiverAnruf, dauer: number): string | null {
  const anker = Date.parse(String(anruf.answeredAt ?? anruf.startedAt));
  return Number.isFinite(anker) ? new Date(anker + dauer * MS_PER_SECOND).toISOString() : null;
}

async function anrufAbgleichen<Fertig, Speicher extends Endespeicher & { aktiveAnrufeAlle: () => Promise<AktiverAnruf[]> }>(
  anruf: AktiverAnruf,
  kennung: string,
  deps: AnrufAbgleichAbhaengigkeiten<Fertig, Speicher>,
): Promise<void> {
  const dauer = dauerSekunden(await deps.leseGespraech(kennung));
  const zeitpunkt = dauer === null ? null : endeZeitpunkt(anruf, dauer);
  if (zeitpunkt === null) {
    deps.logger.warn(`[abgleich] anrufe anruf=${anruf.id} Gespraech nicht sicher beendet, bleibt aktiv`);
    return;
  }
  await beendeAnruf({ id: anruf.id }, { ende: { endstatus: "completed", zeitpunkt, nurEinmal: true } }, deps.wege);
}

export async function anrufeAbgleichen<Fertig, Speicher extends Endespeicher & { aktiveAnrufeAlle: () => Promise<AktiverAnruf[]> }>(
  deps: AnrufAbgleichAbhaengigkeiten<Fertig, Speicher>,
): Promise<void> {
  const aktive = await deps.wege.store.aktiveAnrufeAlle();
  for (const anruf of aktive) {
    const kennung = anruf.elevenlabsConversationId;
    if (anruf.status !== ANRUF_AKTIV || !kennung || !istAltGenug(anruf)) continue;
    try {
      await anrufAbgleichen(anruf, kennung, deps);
    } catch (err) {
      deps.logger.warn(`[abgleich] anrufe anruf=${anruf.id} ${fehlertext(err)}`);
    }
  }
}
