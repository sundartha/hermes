import {
  KOSTENART,
  MIKRO_CENT_JE_MIKRO_USD,
  fertigesAnbieterErgebnis,
  kostenprofilFuerAnruf,
  parseDecimalToMicroCents,
  pflichtTraegerFuerProfil,
} from "../begriffe/eingang.ts";
import { KOSTEN_QUELLE, fehlerText } from "../utils/eingang.ts";
import { abrechnungsdaten } from "./abrechnungsdaten.ts";
import { meldeFehlt, meldeSpeicherfehler } from "./kosten-fehlen.ts";

interface Anruf {
  tenantId: string;
  callId: string;
}

interface GemeldeteKosten extends Anruf {
  gespraech: { status?: unknown; metadata?: unknown };
}

export interface BetragFehlt {
  grund: string;
  nachholbar: boolean;
}

const BETRAG_ABLEHNUNG = Object.freeze({
  FEHLT: "cost_fiat_fehlt",
  KEIN_FLOAT: "cost_fiat_kein_float",
  NEGATIV: "cost_fiat_negativ",
  NULL_BEI_DAUER: "cost_fiat_null_bei_dauer_groesser_null",
  NULL_DAUER_UNKLAR: "cost_fiat_null_bei_unbrauchbarer_dauer",
  UNKONVERTIERBAR: "cost_fiat_nicht_in_mikro_cents_ueberfuehrbar",
});

export function anrufFuehrtTelnyxSip(call: Parameters<typeof kostenprofilFuerAnruf>[0]): boolean {
  const profilFehlt = call?.costProfile == null;
  if (profilFehlt) return true;
  return pflichtTraegerFuerProfil(kostenprofilFuerAnruf(call)).includes(KOSTENART.TELNYX_SIP);
}

function istNichtNegativeGanzzahl(wert: unknown): boolean {
  return Number.isSafeInteger(wert) && Number(wert) >= 0;
}

function betragBeiNullkosten(dauerSekunden: unknown): { ablehnung: string } | { mikroCents: number } {
  if (!istNichtNegativeGanzzahl(dauerSekunden)) {
    return { ablehnung: BETRAG_ABLEHNUNG.NULL_DAUER_UNKLAR };
  }
  if (Number(dauerSekunden) > 0) return { ablehnung: BETRAG_ABLEHNUNG.NULL_BEI_DAUER };
  return { mikroCents: 0 };
}

function betragAusMetadaten(metadata: unknown): { ablehnung: string } | { mikroCents: number } {
  const costFiat: unknown = Reflect.get(Object(metadata), "cost_fiat");
  if (costFiat === undefined || costFiat === null) return { ablehnung: BETRAG_ABLEHNUNG.FEHLT };
  if (typeof costFiat !== "number" || !Number.isFinite(costFiat))
    return { ablehnung: BETRAG_ABLEHNUNG.KEIN_FLOAT };
  if (costFiat < 0) return { ablehnung: BETRAG_ABLEHNUNG.NEGATIV };
  if (costFiat === 0) return betragBeiNullkosten(Reflect.get(Object(metadata), "call_duration_secs"));
  const mikroCents = parseDecimalToMicroCents(String(costFiat));
  return mikroCents === null ? { ablehnung: BETRAG_ABLEHNUNG.UNKONVERTIERBAR } : { mikroCents };
}

export function gespraechskosten(metadata: unknown): { mikroUsd: number; loeschen: boolean } | { ablehnung: string } {
  const betrag = betragAusMetadaten(metadata);
  if ("ablehnung" in betrag) return betrag;
  const einstellungen: unknown = Reflect.get(Object(metadata), "deletion_settings");
  return {
    mikroUsd: Math.round(betrag.mikroCents / MIKRO_CENT_JE_MIKRO_USD),
    loeschen: Reflect.get(Object(einstellungen), "delete_transcript_and_pii") === true,
  };
}

export async function gespraechskostenErfassen({ tenantId, callId, gespraech }: GemeldeteKosten): Promise<BetragFehlt | null> {
  if (!fertigesAnbieterErgebnis(gespraech)) return { grund: "gespraech_nicht_fertig", nachholbar: true };
  const kosten = gespraechskosten(gespraech.metadata);
  if ("ablehnung" in kosten) return { grund: kosten.ablehnung, nachholbar: false };
  try {
    await abrechnungsdaten.anrufkosten.ablegen({ tenantId, callId, elevenlabsMikroUsd: kosten.mikroUsd, elevenlabsLoeschenOffen: kosten.loeschen });
    return null;
  } catch (fehler) {
    console.error(`[anrufkosten] Betrag von ElevenLabs nicht gespeichert call=${callId}: ${fehlerText(fehler)}`);
    return { grund: "speichern_gescheitert", nachholbar: true };
  }
}

export async function gespraechskostenFehlen({ tenantId, callId, grund }: Anruf & { grund: string }): Promise<void> {
  try {
    if (await abrechnungsdaten.anrufkosten.elevenlabsFehltVermerken({ tenantId, callId })) meldeFehlt(KOSTEN_QUELLE.elevenlabs, grund, callId);
  } catch (fehler) {
    meldeSpeicherfehler(fehler, callId);
  }
}

export async function gemeldeteKostenUebernehmen({ tenantId, callId, gespraech }: GemeldeteKosten): Promise<boolean> {
  const betragFehlt = await gespraechskostenErfassen({ tenantId, callId, gespraech });
  if (betragFehlt?.nachholbar) return false;
  if (betragFehlt) await gespraechskostenFehlen({ tenantId, callId, grund: betragFehlt.grund });
  return true;
}
