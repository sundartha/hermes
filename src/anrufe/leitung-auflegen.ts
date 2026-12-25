import { ANRUF_STEUERN_FRIST_MS } from "../begriffe/anrufe.ts";
import { MS_PER_MINUTE, MS_PER_SECOND } from "../utils/timer.ts";
import { legeAnrufAuf, wirfAuflegefehler, type VoiceControl } from "./call-termination.ts";

const LOG_TAG = "[auflegen]";
const SPIEL_MS = MS_PER_SECOND;
const LIMIT = 50;
const OFFEN_BIS_FEHLER = 5;
const GRENZE_ERNEUT_MS = MS_PER_MINUTE;
const VERDOPPLUNG = 2;

export const AUFLEGEN_ERGEBNIS = Object.freeze({ ANGENOMMEN: "angenommen", BEENDET: "beendet", UNBEKANNT: "unbekannt" });

interface Vermerk {
  leitung: string;
  weg: string;
  provider: string | null;
  callId: string;
  tenantId: string;
  versuche: number;
}

interface LeitungAuflegenSpeicher {
  vermerkeAuflegen: (vermerk: Omit<Vermerk, "versuche" | "provider"> & { provider: string | undefined; leaseMs: number }) => Promise<Vermerk | null>;
  faelligeAuflegungen: (anfrage: { limit: number; leaseMs: number }) => Promise<Vermerk[]>;
  verschiebeAuflegen: (anfrage: { leitung: string; wartenMs: number }) => Promise<void>;
  auflegenErledigt: (leitung: string) => Promise<void>;
}

export interface LeitungAuflegen {
  legeAuf: (auftrag: { call: { id: string; tenantId: string; provider?: string | undefined }; leitung: string; weg: "callControl" }) => Promise<void>;
  endeUeberSid: (provider: string | undefined, sid: string) => Promise<unknown>;
  bestaetige: (leitung: string) => Promise<void>;
  takt: () => Promise<void>;
}

const text = (fehler: unknown) => String(Reflect.get(Object(fehler), "message"));

export function makeLeitungAuflegen({ store, voiceControl, taktMs, erneutMs }: { store: LeitungAuflegenSpeicher; voiceControl: (provider: string | undefined) => VoiceControl; taktMs: number; erneutMs: number }): LeitungAuflegen {
  const leaseMs = Math.max(taktMs, ANRUF_STEUERN_FRIST_MS + SPIEL_MS);

  async function befehl({ leitung, provider }: Pick<Vermerk, "leitung"> & { provider: string | null | undefined }) {
    const ergebnisse = await legeAnrufAuf({ steuerung: voiceControl(provider ?? undefined), beine: [leitung] });
    if (ergebnisse === "kein-weg") return undefined;
    const [ergebnis] = ergebnisse;
    if (ergebnis?.status === "rejected") throw ergebnis.reason;
    return ergebnis?.status === "fulfilled" ? ergebnis.value : undefined;
  }

  async function versuch(vermerk: Pick<Vermerk, "leitung" | "provider" | "callId" | "versuche">): Promise<void> {
    const { leitung, callId, versuche } = vermerk;
    let fehler: { grund: unknown } | undefined;
    let ergebnis: unknown;
    try {
      ergebnis = await befehl(vermerk);
    } catch (grund) {
      fehler = { grund };
    }
    if (ergebnis === AUFLEGEN_ERGEBNIS.BEENDET || ergebnis === AUFLEGEN_ERGEBNIS.UNBEKANNT) {
      if (ergebnis === AUFLEGEN_ERGEBNIS.UNBEKANNT) console.warn(`${LOG_TAG} Telnyx kennt die Leitung nicht, nichts mehr zu tun leitung=${leitung} call=${callId}`);
      await store.auflegenErledigt(leitung);
      return;
    }
    await store.verschiebeAuflegen({ leitung, wartenMs: Math.min(erneutMs * VERDOPPLUNG ** (versuche - 1), GRENZE_ERNEUT_MS) });
    if (versuche === OFFEN_BIS_FEHLER) console.error(`${LOG_TAG} Auflegen nach ${String(OFFEN_BIS_FEHLER)} Versuchen nicht bestaetigt leitung=${leitung} call=${callId}`);
    if (fehler) throw fehler.grund;
  }

  return {
    async legeAuf({ call, leitung, weg }) {
      let vermerk;
      try {
        vermerk = await store.vermerkeAuflegen({ leitung, weg, provider: call.provider, callId: call.id, tenantId: call.tenantId, leaseMs });
      } catch (schreibfehler) {
        await befehl({ leitung, provider: call.provider }).catch((fehler: unknown) => {
          console.warn(`${LOG_TAG} Auflegen ohne Vermerk fehlgeschlagen leitung=${leitung} call=${call.id}: ${text(fehler)}`);
        });
        throw schreibfehler;
      }
      if (vermerk) await versuch(vermerk);
    },
    endeUeberSid: (provider, sid) => legeAnrufAuf({ steuerung: voiceControl(provider), beine: [], sid }).then(wirfAuflegefehler),
    bestaetige: (leitung) => store.auflegenErledigt(leitung),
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
