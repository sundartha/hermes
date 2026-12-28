import type { AnrufZustand } from "../begriffe/eingang.ts";

interface Anruf {
  id: string;
  status: AnrufZustand;
  tenantId: string;
  twilioSid: string;
  direction?: string;
  callControlId?: string | null;
  elevenlabsConversationId?: string | null;
}

export interface StartGescheitertWege {
  store: { aktiveAnrufeMitSchluessel: (schluessel: "konversation", wert: string) => Promise<Anruf[]> };
  beendeGescheitertenStart: (call: Anruf, fehlergrund: string) => Promise<void>;
}

export async function beendeAnrufZurKonversation(
  { store, beendeGescheitertenStart }: StartGescheitertWege,
  { conversationId, grund }: { conversationId: string; grund: string },
): Promise<void> {
  const anrufe = await store.aktiveAnrufeMitSchluessel("konversation", conversationId);
  const call = anrufe.find((anruf) => anruf.elevenlabsConversationId === conversationId);
  if (call?.direction !== "outbound" || call.callControlId) return;
  await beendeGescheitertenStart(call, grund);
  console.log(`[el-meldung] anrufstart gescheitert call=${call.id} grund=${grund}`);
}
