import { ANRUF_STEUERN_FRIST_MS } from "../begriffe/eingang.ts";
import { MS_PER_MINUTE, MS_PER_SECOND } from "../utils/eingang.ts";
import { legeAnrufAuf, type VoiceControl } from "./call-termination.ts";

const LOG_TAG = "[auflegen]";
const SPIEL_MS = MS_PER_SECOND;
const ANFRAGEN_JE_VERSUCH = 2;
const LIMIT = 50;
const OFFEN_BIS_FEHLER = 5;
const GRENZE_ERNEUT_MS = MS_PER_MINUTE;
const VERDOPPLUNG = 2;

export const AUFLEGEN_ERGEBNIS = Object.freeze({ ANGENOMMEN: "angenommen", BEENDET: "beendet", UNBEKANNT: "unbekannt" });

export type Leitungsstand = { stand: "lebt" } | { stand: "beendet"; endeUm: string; status?: string } | { stand: "unbekannt"; status?: string };

type Steuerung = VoiceControl & { texmlStand: (callSid: string) => Promise<Leitungsstand> };

interface Vermerk {
  leitung: string;
  weg: "callControl" | "texml";
  provider: string | null;
  callId: string;
  tenantId: string;
  gewolltUm: string;
  versuche: number;
}

export type Leitungsende = Pick<Vermerk, "leitung" | "weg" | "callId"> & { endeUm: string; status?: string | undefined };

interface LeitungAuflegenSpeicher {
  vermerkeAuflegen: (vermerk: { leitung: string; weg: "callControl" | "texml"; provider: string | undefined; callId: string; tenantId: string; leaseMs: number; meldetSichNoch: boolean }) => Promise<Vermerk | null>;
  faelligeAuflegungen: (anfrage: { limit: number; leaseMs: number }) => Promise<Vermerk[]>;
  verschiebeAuflegen: (anfrage: { leitung: string; tenantId: string; wartenMs: number }) => Promise<void>;
  auflegenErledigt: (anfrage: { leitung: string; tenantId: string }) => Promise<void>;
  kundeDerLeitung: (leitung: string) => Promise<string | undefined>;
}

export class AuflegenNichtVermerkt extends Error {}

export interface LeitungAuflegen {
  legeAuf: (auftrag: { call: { id: string; tenantId: string; provider?: string | undefined }; leitung: string; weg: "callControl" | "texml"; meldetSichNoch?: boolean }) => Promise<void>;
  legeUnbekannteAuf: (leitung: string) => Promise<void>;
  bestaetige: (leitung: string) => Promise<void>;
  beiLeitungsende: (empfaenger: (ende: Leitungsende) => Promise<void>) => void;
  meldeLeitungsende: (ende: Leitungsende) => Promise<void>;
  takt: () => Promise<void>;
}

const text = (fehler: unknown) => String(Reflect.get(Object(fehler), "message"));

export function naechsterVersuchInMs({ erneutMs, versuche }: { erneutMs: number; versuche: number }): number {
  return Math.min(erneutMs * VERDOPPLUNG ** (versuche - 1), GRENZE_ERNEUT_MS);
}

export function makeLeitungAuflegen({ store, voiceControl, taktMs, erneutMs }: { store: LeitungAuflegenSpeicher; voiceControl: (provider: string | undefined) => Steuerung; taktMs: number; erneutMs: number }): LeitungAuflegen {
  let empfaenger: ((ende: Leitungsende) => Promise<void>) | undefined;
  const leaseMs = Math.max(taktMs, ANFRAGEN_JE_VERSUCH * ANRUF_STEUERN_FRIST_MS + SPIEL_MS);

  async function befehl({ leitung, provider, weg }: Pick<Vermerk, "leitung" | "weg"> & { provider: string | null | undefined }) {
    const steuerung = voiceControl(provider ?? undefined);
    const ergebnisse = await legeAnrufAuf(weg === "texml" ? { steuerung, beine: [], sid: leitung } : { steuerung, beine: [leitung] });
    if (ergebnisse === "kein-weg") return undefined;
    const [ergebnis] = ergebnisse;
    if (ergebnis?.status === "rejected") throw ergebnis.reason;
    return ergebnis?.status === "fulfilled" ? ergebnis.value : undefined;
  }

  async function lautAbfrageBeendet({ leitung, weg, provider, callId }: Pick<Vermerk, "leitung" | "weg" | "provider" | "callId">): Promise<boolean> {
    if (weg !== "texml") return false;
    try {
      const gemeldet = await voiceControl(provider ?? undefined).texmlStand(leitung);
      return gemeldet.stand === "beendet" || (gemeldet.stand === "unbekannt" && gemeldet.status !== undefined);
    } catch (grund) {
      console.warn(`${LOG_TAG} Stand nach dem Auflegen nicht lesbar leitung=${leitung} call=${callId}: ${text(grund)}`);
      return false;
    }
  }

  async function versuch(vermerk: Vermerk): Promise<void> {
    const { leitung, callId, tenantId, versuche } = vermerk;
    let fehler: { grund: unknown } | undefined;
    let ergebnis: unknown;
    try {
      ergebnis = await befehl(vermerk);
    } catch (grund) {
      fehler = { grund };
    }
    const vomBefehlBestaetigt = ergebnis === AUFLEGEN_ERGEBNIS.BEENDET || ergebnis === AUFLEGEN_ERGEBNIS.UNBEKANNT;
    if (vomBefehlBestaetigt || (await lautAbfrageBeendet(vermerk))) {
      if (ergebnis === AUFLEGEN_ERGEBNIS.UNBEKANNT) console.warn(`${LOG_TAG} Telnyx kennt die Leitung nicht, nichts mehr zu tun leitung=${leitung} call=${callId}`);
      try {
        await empfaenger?.({ leitung, weg: vermerk.weg, callId, endeUm: vermerk.gewolltUm });
        await store.auflegenErledigt({ leitung, tenantId });
        return;
      } catch (grund) {
        fehler = { grund };
      }
    }
    await store.verschiebeAuflegen({ leitung, tenantId, wartenMs: naechsterVersuchInMs({ erneutMs, versuche }) });
    if (versuche === OFFEN_BIS_FEHLER) console.error(`${LOG_TAG} Auflegen nach ${String(OFFEN_BIS_FEHLER)} Versuchen nicht bestaetigt leitung=${leitung} call=${callId}`);
    if (fehler) throw fehler.grund;
  }

  return {
    async legeAuf({ call, leitung, weg, meldetSichNoch = false }) {
      let vermerk;
      try {
        vermerk = await store.vermerkeAuflegen({ leitung, weg, provider: call.provider, callId: call.id, tenantId: call.tenantId, leaseMs, meldetSichNoch });
      } catch (schreibfehler) {
        await befehl({ leitung, weg, provider: call.provider }).catch((fehler: unknown) => {
          console.warn(`${LOG_TAG} Auflegen ohne Vermerk fehlgeschlagen leitung=${leitung} call=${call.id}: ${text(fehler)}`);
        });
        throw new AuflegenNichtVermerkt(`Auflegen nicht vermerkt: ${text(schreibfehler)}`, { cause: schreibfehler });
      }
      if (vermerk) await versuch(vermerk);
    },
    async legeUnbekannteAuf(leitung) {
      await befehl({ leitung, weg: "callControl", provider: undefined });
    },
    async bestaetige(leitung) {
      const tenantId = await store.kundeDerLeitung(leitung);
      if (tenantId !== undefined) await store.auflegenErledigt({ leitung, tenantId });
    },
    beiLeitungsende: (neu) => {
      empfaenger = neu;
    },
    meldeLeitungsende: async (ende) => empfaenger?.(ende),
    async takt() {
      const faellige = await store.faelligeAuflegungen({ limit: LIMIT, leaseMs });
      await Promise.all(faellige.map(async (vermerk) => {
        try {
          await versuch(vermerk);
        } catch (fehler) {
          console.warn(`${LOG_TAG} Auflegen fehlgeschlagen, wird wiederholt leitung=${vermerk.leitung} call=${vermerk.callId}: ${text(fehler)}`);
        }
      }));
    },
  };
}
