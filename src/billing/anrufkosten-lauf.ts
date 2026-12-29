import { fertigesAnbieterErgebnis, MIKRO_CENT_JE_MIKRO_USD } from "../begriffe/eingang.ts";
import { elBelegBetrag } from "./kosten-beleg.ts";
import {
  KOSTEN_QUELLE,
  zaehleKostenFehlend,
  fehlerText,
  HTTP_NOT_FOUND,
  MS_PER_HOUR,
  MS_PER_MINUTE,
} from "../utils/eingang.ts";
import { kiKostenMikroUsd } from "./ki-kosten.ts";

const WARTEZEIT_MINUTEN = 2;
const FENSTER_STUNDEN = 72;
const WARTEZEIT_MS = WARTEZEIT_MINUTEN * MS_PER_MINUTE;
const FENSTER_MS = FENSTER_STUNDEN * MS_PER_HOUR;

export const ANRUFKOSTEN_TAKT_MS = MS_PER_MINUTE;

const QUELLE = Object.freeze({ ELEVENLABS: KOSTEN_QUELLE.elevenlabs, SPEICHER: KOSTEN_QUELLE.speicher });

interface OffenerAnruf {
  id: string;
  tenantId: string;
  elevenlabsConversationId: string | null;
  elevenlabsLoeschenOffen: boolean;
}

interface Anrufkosten {
  offeneKiAntworten: () => Promise<OffeneKiAntwort[]>;
  kiAntwortAblegen: (antwort: OffeneKiAntwort, kostenMikroUsd: number) => Promise<void>;
  offeneAnrufe: (anfrage: { seitIso: string; bisIso: string }) => Promise<OffenerAnruf[]>;
  ablegen: (zeile: {
    tenantId: string;
    callId: string;
    elevenlabsMikroUsd: number;
    elevenlabsLoeschenOffen: boolean;
  }) => Promise<void>;
  gespraechGeloescht: (anruf: { tenantId: string; callId: string }) => Promise<void>;
}

interface OffeneKiAntwort {
  id: string;
  tenantId: string;
  callId: string;
  zweck: "zusammenfassung" | "uebersetzung" | "briefing";
  modell: string;
  eingabeTokens: number;
  cacheSchreibTokens: number;
  cacheLeseTokens: number;
  ausgabeTokens: number;
  grund: string;
  erfasstAm: string;
}

interface Gespraech {
  status?: unknown;
  metadata?: unknown;
}

interface Abhaengigkeiten {
  speicher: Anrufkosten;
  leseGespraech: (gespraechId: string) => Promise<Gespraech | null>;
  loescheGespraech: (gespraechId: string) => Promise<{ accepted: boolean; status: number | null }>;
  jetzt: () => number;
}

type Betrag = { wert: number; loeschen: boolean } | { grund: string };

function meldeFehlt(quelle: string, grund: string, callId: string): void {
  console.warn(`[anrufkosten] quelle=${quelle} grund=${grund} call=${callId}`);
  zaehleKostenFehlend(quelle);
}

function sollGeloeschtWerden(metadata: unknown): boolean {
  const einstellungen: unknown = Reflect.get(Object(metadata), "deletion_settings");
  return Reflect.get(Object(einstellungen), "delete_transcript_and_pii") === true;
}

async function elevenlabsBetrag(leseGespraech: Abhaengigkeiten["leseGespraech"], gespraechId: string): Promise<Betrag> {
  let gespraech: Gespraech | null;
  try {
    gespraech = await leseGespraech(gespraechId);
  } catch (err) {
    return { grund: `abruf_fehlgeschlagen:${fehlerText(err)}`.replace(/\s+/g, "_") };
  }
  if (gespraech === null) return { grund: "abruf_ohne_antwort" };
  if (!fertigesAnbieterErgebnis(gespraech)) return { grund: "gespraech_nicht_fertig" };
  const ergebnis = elBelegBetrag(gespraech.metadata);
  if ("ablehnung" in ergebnis) return { grund: ergebnis.ablehnung };
  return { wert: Math.round(ergebnis.mikroCents / MIKRO_CENT_JE_MIKRO_USD), loeschen: sollGeloeschtWerden(gespraech.metadata) };
}

export function macheAnrufkostenLauf({ speicher, leseGespraech, loescheGespraech, jetzt }: Abhaengigkeiten): { sammeln: () => Promise<void> } {
  async function loesche(anruf: OffenerAnruf, gespraechId: string): Promise<void> {
    const { accepted, status } = await loescheGespraech(gespraechId);
    if (!accepted && status !== HTTP_NOT_FOUND) {
      meldeFehlt(QUELLE.ELEVENLABS, `loeschen_gescheitert:${String(status ?? "ohne_antwort")}`, anruf.id);
      return;
    }
    await speicher.gespraechGeloescht({ tenantId: anruf.tenantId, callId: anruf.id });
  }

  async function legeKostenAb(anruf: OffenerAnruf): Promise<void> {
    const gespraechId = anruf.elevenlabsConversationId;
    const elevenlabs: Betrag = gespraechId === null ? { wert: 0, loeschen: false } : await elevenlabsBetrag(leseGespraech, gespraechId);
    if ("grund" in elevenlabs) {
      meldeFehlt(QUELLE.ELEVENLABS, elevenlabs.grund, anruf.id);
      return;
    }
    await speicher.ablegen({
      tenantId: anruf.tenantId,
      callId: anruf.id,
      elevenlabsMikroUsd: elevenlabs.wert,
      elevenlabsLoeschenOffen: elevenlabs.loeschen,
    });
    if (gespraechId !== null && elevenlabs.loeschen) await loesche(anruf, gespraechId);
  }

  async function verarbeite(anruf: OffenerAnruf): Promise<void> {
    try {
      const gespraechId = anruf.elevenlabsConversationId;
      if (anruf.elevenlabsLoeschenOffen && gespraechId !== null) await loesche(anruf, gespraechId);
      else await legeKostenAb(anruf);
    } catch (err) {
      meldeFehlt(QUELLE.SPEICHER, fehlerText(err).replace(/\s+/g, "_"), anruf.id);
    }
  }

  async function vermerkAufloesen(vermerk: OffeneKiAntwort): Promise<boolean> {
    if (vermerk.grund === "nutzung") return false;
    const kosten = kiKostenMikroUsd(vermerk);
    if (kosten === null) return false;
    try {
      await speicher.kiAntwortAblegen(vermerk, kosten);
      return true;
    } catch (err) {
      meldeFehlt(QUELLE.SPEICHER, fehlerText(err).replace(/\s+/g, "_"), vermerk.callId);
      return false;
    }
  }

  async function kiNachholen(): Promise<void> {
    let offene: OffeneKiAntwort[];
    try {
      offene = await speicher.offeneKiAntworten();
    } catch (err) {
      meldeFehlt(QUELLE.SPEICHER, fehlerText(err).replace(/\s+/g, "_"), "-");
      return;
    }
    const grenze = jetzt() - FENSTER_MS;
    for (const vermerk of offene) {
      const aufgeloest = await vermerkAufloesen(vermerk);
      if (!aufgeloest && new Date(vermerk.erfasstAm).getTime() >= grenze) zaehleKostenFehlend(KOSTEN_QUELLE.ki);
    }
  }

  let laeuft = false;

  async function einLauf(): Promise<void> {
    await kiNachholen();
    const jetztMs = jetzt();
    const iso = (ms: number) => new Date(ms).toISOString();
    let offene: OffenerAnruf[];
    try {
      offene = await speicher.offeneAnrufe({
        seitIso: iso(jetztMs - FENSTER_MS),
        bisIso: iso(jetztMs - WARTEZEIT_MS),
      });
    } catch (err) {
      meldeFehlt(QUELLE.SPEICHER, fehlerText(err).replace(/\s+/g, "_"), "-");
      return;
    }
    for (const anruf of offene) await verarbeite(anruf);
  }

  return {
    async sammeln(): Promise<void> {
      if (laeuft) return;
      laeuft = true;
      try {
        await einLauf();
      } finally {
        laeuft = false;
      }
    },
  };
}
