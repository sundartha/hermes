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
const TELNYX_FRIST_MS = MS_PER_HOUR;
const WARTEZEIT_MS = WARTEZEIT_MINUTEN * MS_PER_MINUTE;
const FENSTER_MS = FENSTER_STUNDEN * MS_PER_HOUR;

export const ANRUFKOSTEN_TAKT_MS = MS_PER_MINUTE;

const QUELLE = Object.freeze({ ELEVENLABS: KOSTEN_QUELLE.elevenlabs, SPEICHER: KOSTEN_QUELLE.speicher, TELNYX: KOSTEN_QUELLE.telnyx });

interface OffenerAnruf {
  id: string;
  tenantId: string;
  elevenlabsConversationId: string | null;
  elevenlabsLoeschenOffen: boolean;
}

interface Zeitraum {
  seitIso: string;
  bisIso: string;
}

interface Anrufkosten {
  offeneKiAntworten: () => Promise<OffeneKiAntwort[]>;
  kiAntwortAblegen: (antwort: OffeneKiAntwort, kostenMikroUsd: number) => Promise<void>;
  telnyxFehlende: (anfrage: Zeitraum) => Promise<{ id: string; tenantId: string }[]>;
  telnyxFehltVermerken: (anruf: { tenantId: string; callId: string }) => Promise<boolean>;
  offeneAnrufe: (anfrage: Zeitraum) => Promise<OffenerAnruf[]>;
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

function meldeSpeicherfehler(err: unknown, callId: string): void {
  meldeFehlt(QUELLE.SPEICHER, fehlerText(err).replace(/\s+/g, "_"), callId);
}

function beendetVor(mindestensMs: number, jetztMs: number): Zeitraum {
  return { seitIso: new Date(jetztMs - FENSTER_MS).toISOString(), bisIso: new Date(jetztMs - mindestensMs).toISOString() };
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
      meldeSpeicherfehler(err, anruf.id);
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
      meldeSpeicherfehler(err, vermerk.callId);
      return false;
    }
  }

  async function kiNachholen(): Promise<void> {
    let offene: OffeneKiAntwort[];
    try {
      offene = await speicher.offeneKiAntworten();
    } catch (err) {
      meldeSpeicherfehler(err, "-");
      return;
    }
    const grenze = jetzt() - FENSTER_MS;
    for (const vermerk of offene) {
      const aufgeloest = await vermerkAufloesen(vermerk);
      if (!aufgeloest && new Date(vermerk.erfasstAm).getTime() >= grenze) zaehleKostenFehlend(KOSTEN_QUELLE.ki);
    }
  }

  async function telnyxFehltMelden(tenantId: string, callId: string): Promise<void> {
    try {
      if (await speicher.telnyxFehltVermerken({ tenantId, callId })) meldeFehlt(QUELLE.TELNYX, "keine_kostenmeldung", callId);
    } catch (err) {
      meldeSpeicherfehler(err, callId);
    }
  }

  async function telnyxFehlendeMelden(): Promise<void> {
    try {
      for (const { id, tenantId } of await speicher.telnyxFehlende(beendetVor(TELNYX_FRIST_MS, jetzt()))) await telnyxFehltMelden(tenantId, id);
    } catch (err) {
      meldeSpeicherfehler(err, "-");
    }
  }

  let laeuft = false;

  async function einLauf(): Promise<void> {
    await kiNachholen();
    await telnyxFehlendeMelden();
    let offene: OffenerAnruf[];
    try {
      offene = await speicher.offeneAnrufe(beendetVor(WARTEZEIT_MS, jetzt()));
    } catch (err) {
      meldeSpeicherfehler(err, "-");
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
