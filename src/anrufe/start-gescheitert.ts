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

interface Wege {
  store: {
    aktiveAnrufeMitSchluessel: (schluessel: "konversation", wert: string) => Promise<Anruf[]>;
    anrufstartFehler: {
      ablegen: (meldung: Startfehler) => Promise<void>;
      grundZu: (conversationId: string) => Promise<string | null>;
    };
  };
  beendeGescheitertenStart: (call: Anruf, fehlergrund: string) => Promise<void>;
}

interface Startfehler {
  conversationId: string;
  grund: string;
}

export interface StartGescheitert {
  melde: (meldung: Startfehler) => Promise<void>;
  wendeAn: (conversationId: string) => Promise<void>;
}

export function makeStartGescheitert({ store, beendeGescheitertenStart }: Wege): StartGescheitert {
  async function wendeAn(conversationId: string): Promise<void> {
    const grund = await store.anrufstartFehler.grundZu(conversationId);
    if (!grund) return;
    const anrufe = await store.aktiveAnrufeMitSchluessel("konversation", conversationId);
    const call = anrufe.find((anruf) => anruf.elevenlabsConversationId === conversationId);
    if (call?.direction !== "outbound" || call.callControlId) return;
    await beendeGescheitertenStart(call, grund);
    console.log(`[el-meldung] anrufstart gescheitert call=${call.id} grund=${grund}`);
  }

  return {
    async melde(meldung) {
      await store.anrufstartFehler.ablegen(meldung);
      await wendeAn(meldung.conversationId);
    },
    wendeAn,
  };
}
