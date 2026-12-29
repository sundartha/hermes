import { NICHT_ERREICHT_FRIST_MS, elevenLabsAuftragGrund } from "../begriffe/eingang.ts";
import { HTTP_OK, MS_PER_SECOND, anfrage } from "../utils/eingang.ts";
import { startSipTrunkCall, type ConvaiKonto } from "./convai.ts";

const AUFTRAG_FRIST_MS = 20_000;

interface Anruf {
  id: string;
  tenantId: string;
  from: string;
  to: string;
}

interface Anrufauftrag {
  agent_id: string;
  agent_phone_number_id: string;
  to_number: string;
  async: true;
  telephony_call_config: { ringing_timeout_secs: number };
  conversation_initiation_client_data: unknown;
}

interface Abhaengigkeiten<A extends Anruf> {
  store: {
    numberRecordByE164: (e164: string, nurUnter: { mandant: string }) => Promise<{ providerAgentPhoneNumberId?: string | null } | null | undefined>;
  };
  konto: () => ConvaiKonto & { agentId: string };
  nurErfunden: () => boolean;
  initInhaltFor: (call: A) => Promise<unknown>;
  haltAnrufStartFest: (call: A, conversationId: string) => Promise<void>;
}

export interface AnrufBeauftragung<A extends Anruf> {
  bereiteVor: (call: A) => Promise<Anrufauftrag>;
  erteile: (call: A, auftrag: Anrufauftrag) => Promise<void>;
}

function mitStartgrund(fehler: unknown): Error {
  const status: unknown = Reflect.get(Object(fehler), "providerStatus");
  const startgrund = elevenLabsAuftragGrund({ status: typeof status === "number" ? status : null });
  return Object.assign(fehler instanceof Error ? fehler : new Error(String(fehler)), { startgrund });
}

function kennungAus(antwort: Awaited<ReturnType<typeof startSipTrunkCall>>): string {
  const success = antwort?.["success"];
  const conversationId = antwort?.conversation_id;
  if (success !== false && typeof conversationId === "string" && conversationId) return conversationId;
  const startgrund = elevenLabsAuftragGrund({ status: HTTP_OK, success });
  if (success === false) throw Object.assign(new Error("ElevenLabs hat den Anrufauftrag abgelehnt"), { startgrund, providerStatus: HTTP_OK });
  throw Object.assign(new Error("ElevenLabs hat auf den Anrufauftrag keine Gespraechskennung geliefert"), { startgrund });
}

export function makeAnrufBeauftragung<A extends Anruf>({ store, konto, nurErfunden, initInhaltFor, haltAnrufStartFest }: Abhaengigkeiten<A>): AnrufBeauftragung<A> {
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
    async erteile(call, auftrag) {
      await haltAnrufStartFest(call, await beauftrage(call, auftrag));
    },
  };
}
