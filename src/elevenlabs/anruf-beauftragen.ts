import { NICHT_ERREICHT_FRIST_MS, elevenLabsAuftragGrund } from "../begriffe/eingang.ts";
import { HTTP_OK, MS_PER_SECOND, anfrage, fehlerText } from "../utils/eingang.ts";
import { fetchPhoneNumber, gespraechskennungVon, startSipTrunkCall, type ConvaiKonto } from "./convai.ts";

const AUFTRAG_FRIST_MS = 20_000;
const AUSGANG_FRIST_MS = 8_000;

const AUSGANG_GRUND = Object.freeze({
  KEIN_AUSGANG: "kein_ausgang",
  NICHT_LESBAR: "ausgang_nicht_lesbar",
});

interface Anruf {
  id: string;
  tenantId: string;
  from: string | null;
  to: string | null;
}

interface Anrufauftrag {
  agent_id: string;
  agent_phone_number_id: string;
  to_number: string | null;
  async: true;
  telephony_call_config: { ringing_timeout_secs: number };
  conversation_initiation_client_data: unknown;
}

interface Abhaengigkeiten<A extends Anruf> {
  store: {
    numberRecordByE164: (e164: string | null, nurUnter: { mandant: string }) => Promise<{ providerAgentPhoneNumberId?: string | null } | null | undefined>;
  };
  konto: () => ConvaiKonto & { agentId: string };
  nurErfunden: () => boolean;
  hatAusgang: (registrierung: Awaited<ReturnType<typeof fetchPhoneNumber>>) => boolean;
  initInhaltFor: (call: A) => Promise<unknown>;
  haltAnrufStartFest: (call: A, conversationId: string) => Promise<void>;
}

export interface AnrufBeauftragung<A extends Anruf> {
  bereiteVor: (call: A) => Promise<Anrufauftrag>;
  ausgangHindernis: (call: A, auftrag: Anrufauftrag) => Promise<string | null>;
  erteile: (call: A, auftrag: Anrufauftrag) => Promise<void>;
}

function mitStartgrund(fehler: unknown): Error {
  const status: unknown = Reflect.get(Object(fehler), "providerStatus");
  const startgrund = elevenLabsAuftragGrund({ status: typeof status === "number" ? status : null });
  return Object.assign(fehler instanceof Error ? fehler : new Error(String(fehler)), { startgrund });
}

function kennungAus(antwort: Awaited<ReturnType<typeof startSipTrunkCall>>): string {
  const conversationId = gespraechskennungVon(antwort);
  if (conversationId !== null) return conversationId;
  const success = antwort?.["success"];
  const startgrund = elevenLabsAuftragGrund({ status: HTTP_OK, success });
  if (success === false) throw Object.assign(new Error("ElevenLabs hat den Anrufauftrag abgelehnt"), { startgrund, providerStatus: HTTP_OK });
  throw Object.assign(new Error("ElevenLabs hat auf den Anrufauftrag keine Gespraechskennung geliefert"), { startgrund });
}

export function makeAnrufBeauftragung<A extends Anruf>({ store, konto, nurErfunden, hatAusgang, initInhaltFor, haltAnrufStartFest }: Abhaengigkeiten<A>): AnrufBeauftragung<A> {
  async function beauftrage(call: A, body: Anrufauftrag): Promise<string> {
    if (nurErfunden()) return `conv_fake_${call.id}`;
    const antwort = await startSipTrunkCall({ fetchImpl: anfrage, account: konto(), body, timeoutMs: AUFTRAG_FRIST_MS }).catch((fehler: unknown) => {
      throw mitStartgrund(fehler);
    });
    return kennungAus(antwort);
  }

  return {
    async bereiteVor(call) {
      const { agentId } = konto();
      if (!agentId) throw new Error("ELEVENLABS_AGENT_ID fehlt");
      const nummer = await store.numberRecordByE164(call.from, { mandant: call.tenantId });
      if (!nummer?.providerAgentPhoneNumberId) throw new Error("Die Absendernummer ist nicht bei ElevenLabs registriert");
      return {
        agent_id: agentId,
        agent_phone_number_id: nummer.providerAgentPhoneNumberId,
        to_number: call.to,
        async: true,
        telephony_call_config: { ringing_timeout_secs: NICHT_ERREICHT_FRIST_MS / MS_PER_SECOND },
        conversation_initiation_client_data: await initInhaltFor(call),
      };
    },
    async ausgangHindernis(call, { agent_phone_number_id: phoneNumberId }) {
      if (nurErfunden()) return null;
      try {
        const registrierung = await fetchPhoneNumber({ fetchImpl: anfrage, account: konto(), phoneNumberId, timeoutMs: AUSGANG_FRIST_MS });
        return hatAusgang(registrierung) ? null : AUSGANG_GRUND.KEIN_AUSGANG;
      } catch (fehler) {
        console.error(`[place_call] Ausgang der Absendernummer nicht lesbar call=${call.id}:`, fehlerText(fehler));
        return AUSGANG_GRUND.NICHT_LESBAR;
      }
    },
    async erteile(call, auftrag) {
      await haltAnrufStartFest(call, await beauftrage(call, auftrag));
    },
  };
}
