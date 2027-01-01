import { elevenLabsWaehlt } from "../begriffe/eingang.ts";
import type { AktiverAnruf } from "../begriffe/eingang.ts";

type Anruf = Pick<AktiverAnruf, "id" | "direction" | "callControlId" | "answeredAt" | "costProfile">;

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

const hatBegonnen = (call: Anruf): boolean => Boolean(elevenLabsWaehlt(call) ? call.answeredAt : call.callControlId);

export function makeStartGescheitert({ store, beendeGescheitertenStart }: Wege): StartGescheitert {
  async function wendeAn(conversationId: string): Promise<void> {
    const grund = await store.anrufstartFehler.grundZu(conversationId);
    if (!grund) return;
    const [call] = await store.aktiveAnrufeMitSchluessel("konversation", conversationId);
    if (call?.direction !== "outbound" || hatBegonnen(call)) return;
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
