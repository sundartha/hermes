import { elBelegBetrag } from "./kosten-beleg.ts";
import { KOSTEN_QUELLE, zaehleKostenFehlend } from "../utils/betriebsmessung.ts";
import { fehlerText } from "../utils/fehler-text.ts";
import { MS_PER_HOUR, MS_PER_MINUTE } from "../utils/timer.ts";
import { kiKostenMikroUsd } from "./ki-kosten.ts";
import { minutenpreis, telnyxMinuten } from "./telnyx-minutenpreise.ts";

const WARTEZEIT_MINUTEN = 2;
const REIFEZEIT_STUNDEN = 5;
const FENSTER_STUNDEN = 72;
const MIKRO_CENT_JE_MIKRO_USD = 100;
const WARTEZEIT_MS = WARTEZEIT_MINUTEN * MS_PER_MINUTE;
const REIFEZEIT_MS = REIFEZEIT_STUNDEN * MS_PER_HOUR;
const FENSTER_MS = FENSTER_STUNDEN * MS_PER_HOUR;

export const ANRUFKOSTEN_TAKT_MS = MS_PER_MINUTE;

const QUELLE = Object.freeze({ ELEVENLABS: KOSTEN_QUELLE.elevenlabs, TELNYX: KOSTEN_QUELLE.telnyx, SPEICHER: KOSTEN_QUELLE.speicher });

interface OffenerAnruf {
  id: string;
  tenantId: string;
  direction: string;
  toE164: string | null;
  answeredAt: string | null;
  answeredUnclearReason: string | null;
  endedAt: string;
  elevenlabsConversationId: string | null;
  zeileVorhanden: boolean;
}

interface Anrufkosten {
  offeneKiAntworten: () => Promise<OffeneKiAntwort[]>;
  kiAntwortAblegen: (antwort: OffeneKiAntwort, kostenMikroUsd: number) => Promise<void>;
  offeneAnrufe: (anfrage: { seitIso: string; bisIso: string; reifBisIso: string }) => Promise<OffenerAnruf[]>;
  ablegen: (zeile: {
    tenantId: string;
    callId: string;
    elevenlabsMikroUsd: number;
    geprueft: boolean;
    telnyxMinuten: number;
    telnyxMikroUsd: number;
  }) => Promise<void>;
  elevenlabsGeprueft: (aenderung: { tenantId: string; callId: string; elevenlabsMikroUsd: number }) => Promise<void>;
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

interface Abhaengigkeiten {
  speicher: Anrufkosten;
  leseGespraech: (gespraechId: string) => Promise<{ metadata?: unknown } | null>;
  jetzt: () => number;
}

type Betrag = { wert: number } | { grund: string };

function meldeFehlt(quelle: string, grund: string, callId: string): void {
  console.warn(`[anrufkosten] quelle=${quelle} grund=${grund} call=${callId}`);
  zaehleKostenFehlend(quelle);
}

async function elevenlabsBetrag(leseGespraech: Abhaengigkeiten["leseGespraech"], gespraechId: string): Promise<Betrag> {
  let gespraech: { metadata?: unknown } | null;
  try {
    gespraech = await leseGespraech(gespraechId);
  } catch (err) {
    return { grund: `abruf_fehlgeschlagen:${fehlerText(err)}`.replace(/\s+/g, "_") };
  }
  if (gespraech === null) return { grund: "abruf_ohne_antwort" };
  const ergebnis = elBelegBetrag(gespraech.metadata);
  if ("ablehnung" in ergebnis) return { grund: ergebnis.ablehnung };
  return { wert: Math.round(ergebnis.mikroCents / MIKRO_CENT_JE_MIKRO_USD) };
}

function telnyxKosten(anruf: OffenerAnruf): { minuten: number; mikroUsd: number } | { grund: string } {
  if (anruf.answeredUnclearReason !== null) return { grund: "annahme_unklar" };
  const minuten = telnyxMinuten(anruf.answeredAt, anruf.endedAt);
  if (minuten === null) return { grund: "zeiten_unbrauchbar" };
  if (minuten === 0) return { minuten, mikroUsd: 0 };
  const preis = minutenpreis(anruf.direction, anruf.toE164);
  return preis === null ? { grund: "kein_minutenpreis" } : { minuten, mikroUsd: minuten * preis };
}

export function macheAnrufkostenLauf({ speicher, leseGespraech, jetzt }: Abhaengigkeiten): { sammeln: () => Promise<void> } {
  async function ersterWert(anruf: OffenerAnruf, reif: boolean): Promise<void> {
    const telnyx = telnyxKosten(anruf);
    if ("grund" in telnyx) {
      meldeFehlt(QUELLE.TELNYX, telnyx.grund, anruf.id);
      return;
    }
    const gespraechId = anruf.elevenlabsConversationId;
    const elevenlabs: Betrag = gespraechId === null ? { wert: 0 } : await elevenlabsBetrag(leseGespraech, gespraechId);
    if ("grund" in elevenlabs) {
      meldeFehlt(QUELLE.ELEVENLABS, elevenlabs.grund, anruf.id);
      return;
    }
    await speicher.ablegen({
      tenantId: anruf.tenantId,
      callId: anruf.id,
      elevenlabsMikroUsd: elevenlabs.wert,
      geprueft: reif || gespraechId === null,
      telnyxMinuten: telnyx.minuten,
      telnyxMikroUsd: telnyx.mikroUsd,
    });
  }

  async function nachpruefen(anruf: OffenerAnruf): Promise<void> {
    if (anruf.elevenlabsConversationId === null) {
      meldeFehlt(QUELLE.ELEVENLABS, "kein_gespraech", anruf.id);
      return;
    }
    const elevenlabs = await elevenlabsBetrag(leseGespraech, anruf.elevenlabsConversationId);
    if ("grund" in elevenlabs) {
      meldeFehlt(QUELLE.ELEVENLABS, elevenlabs.grund, anruf.id);
      return;
    }
    await speicher.elevenlabsGeprueft({ tenantId: anruf.tenantId, callId: anruf.id, elevenlabsMikroUsd: elevenlabs.wert });
  }

  async function verarbeite(anruf: OffenerAnruf, reifBis: number): Promise<void> {
    try {
      if (anruf.zeileVorhanden) await nachpruefen(anruf);
      else await ersterWert(anruf, new Date(anruf.endedAt).getTime() <= reifBis);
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
        reifBisIso: iso(jetztMs - REIFEZEIT_MS),
      });
    } catch (err) {
      meldeFehlt(QUELLE.SPEICHER, fehlerText(err).replace(/\s+/g, "_"), "-");
      return;
    }
    for (const anruf of offene) await verarbeite(anruf, jetztMs - REIFEZEIT_MS);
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
