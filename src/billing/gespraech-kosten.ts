import { MIKRO_CENT_JE_MIKRO_USD, fertigesAnbieterErgebnis } from "../begriffe/eingang.ts";
import { anrufkosten } from "../store/eingang.js";
import { KOSTEN_QUELLE, fehlerText } from "../utils/eingang.ts";
import { elBelegBetrag } from "./kosten-beleg.ts";
import { meldeFehlt, meldeSpeicherfehler } from "./kosten-fehlen.ts";

interface Anruf {
  tenantId: string;
  callId: string;
}

export interface BetragFehlt {
  grund: string;
  nachholbar: boolean;
}

export function gespraechskosten(metadata: unknown): { mikroUsd: number; loeschen: boolean } | { ablehnung: string } {
  const betrag = elBelegBetrag(metadata);
  if ("ablehnung" in betrag) return betrag;
  const einstellungen: unknown = Reflect.get(Object(metadata), "deletion_settings");
  return {
    mikroUsd: Math.round(betrag.mikroCents / MIKRO_CENT_JE_MIKRO_USD),
    loeschen: Reflect.get(Object(einstellungen), "delete_transcript_and_pii") === true,
  };
}

export async function gespraechskostenErfassen({ tenantId, callId, gespraech }: Anruf & {
  gespraech: { status?: unknown; metadata?: unknown };
}): Promise<BetragFehlt | null> {
  if (!fertigesAnbieterErgebnis(gespraech)) return { grund: "gespraech_nicht_fertig", nachholbar: true };
  const kosten = gespraechskosten(gespraech.metadata);
  if ("ablehnung" in kosten) return { grund: kosten.ablehnung, nachholbar: false };
  try {
    await anrufkosten.ablegen({ tenantId, callId, elevenlabsMikroUsd: kosten.mikroUsd, elevenlabsLoeschenOffen: kosten.loeschen });
    return null;
  } catch (fehler) {
    console.error(`[anrufkosten] Betrag von ElevenLabs nicht gespeichert call=${callId}: ${fehlerText(fehler)}`);
    return { grund: "speichern_gescheitert", nachholbar: true };
  }
}

export async function gespraechskostenFehlen({ tenantId, callId, grund }: Anruf & { grund: string }): Promise<void> {
  try {
    if (await anrufkosten.elevenlabsFehltVermerken({ tenantId, callId })) meldeFehlt(KOSTEN_QUELLE.elevenlabs, grund, callId);
  } catch (fehler) {
    meldeSpeicherfehler(fehler, callId);
  }
}
