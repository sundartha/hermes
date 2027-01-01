import type { GespeicherterAnruf } from "../begriffe/eingang.ts";
import {
  KOSTEN_QUELLE,
  zaehleKostenFehlend,
  HTTP_NOT_FOUND,
  MS_PER_HOUR,
  MS_PER_MINUTE,
} from "../utils/eingang.ts";
import { kiKostenMikroUsd } from "./ki-kosten.ts";
import { meldeFehlt, meldeSpeicherfehler } from "./kosten-fehlen.ts";

const WARTEZEIT_MINUTEN = 2;
const FENSTER_STUNDEN = 72;
const TELNYX_FRIST_MS = MS_PER_HOUR;
const WARTEZEIT_MS = WARTEZEIT_MINUTEN * MS_PER_MINUTE;
const FENSTER_MS = FENSTER_STUNDEN * MS_PER_HOUR;

export const ANRUFKOSTEN_TAKT_MS = MS_PER_MINUTE;

type OffenerAnruf = Pick<GespeicherterAnruf, "id" | "tenantId"> & {
  elevenlabsConversationId: NonNullable<GespeicherterAnruf["elevenlabsConversationId"]>;
};

interface Zeitraum {
  seitIso: string;
  bisIso: string;
}

interface Anrufkosten {
  offeneKiAntworten: () => Promise<OffeneKiAntwort[]>;
  kiAntwortAblegen: (antwort: OffeneKiAntwort, kostenMikroUsd: number) => Promise<void>;
  telnyxFehlende: (anfrage: Zeitraum) => Promise<Pick<GespeicherterAnruf, "id" | "tenantId">[]>;
  telnyxFehltVermerken: (anruf: { tenantId: string; callId: string }) => Promise<boolean>;
  offeneAnrufe: (anfrage: Zeitraum) => Promise<OffenerAnruf[]>;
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

interface Abhaengigkeiten {
  speicher: Anrufkosten;
  loescheGespraech: (gespraechId: string) => Promise<{ accepted: boolean; status: number | null }>;
  jetzt: () => number;
}

function beendetVor(mindestensMs: number, jetztMs: number): Zeitraum {
  return { seitIso: new Date(jetztMs - FENSTER_MS).toISOString(), bisIso: new Date(jetztMs - mindestensMs).toISOString() };
}

export function macheAnrufkostenLauf({ speicher, loescheGespraech, jetzt }: Abhaengigkeiten): { sammeln: () => Promise<void> } {
  async function loesche({ id: callId, tenantId, elevenlabsConversationId }: OffenerAnruf): Promise<void> {
    try {
      const { accepted, status } = await loescheGespraech(elevenlabsConversationId);
      if (accepted || status === HTTP_NOT_FOUND) await speicher.gespraechGeloescht({ tenantId, callId });
      else meldeFehlt(KOSTEN_QUELLE.loeschen, `loeschen_gescheitert:${String(status ?? "ohne_antwort")}`, callId);
    } catch (err) {
      meldeSpeicherfehler(err, callId);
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
      if (await speicher.telnyxFehltVermerken({ tenantId, callId })) meldeFehlt(KOSTEN_QUELLE.telnyx, "keine_kostenmeldung", callId);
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
    for (const anruf of offene) await loesche(anruf);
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
