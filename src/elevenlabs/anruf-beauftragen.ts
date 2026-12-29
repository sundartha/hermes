import { NICHT_ERREICHT_FRIST_MS } from "../begriffe/eingang.ts";
import { MS_PER_SECOND, anfrage } from "../utils/eingang.ts";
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

export function makeAnrufBeauftragung<A extends Anruf>({ store, konto, nurErfunden, initInhaltFor, haltAnrufStartFest }: Abhaengigkeiten<A>): AnrufBeauftragung<A> {
  async function beauftrage(call: A, body: Anrufauftrag): Promise<string> {
    if (nurErfunden()) return `conv_fake_${call.id}`;
    const antwort = await startSipTrunkCall({ fetchImpl: anfrage, account: konto(), body, timeoutMs: AUFTRAG_FRIST_MS });
    const conversationId = antwort?.conversation_id;
    if (antwort?.["success"] === false || typeof conversationId !== "string" || !conversationId)
      throw new Error("ElevenLabs hat auf den Anrufauftrag keine Gespraechskennung geliefert");
    return conversationId;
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
