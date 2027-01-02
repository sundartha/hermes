import { elevenLabsWaehlt } from "../begriffe/eingang.ts";
import type { GespeicherterAnruf } from "../begriffe/eingang.ts";
import type { AnrufstartFehlerAblage } from "./anrufstart-fehler-sql.ts";
import type { CallLifecycle } from "./call-lifecycle.ts";

type Anruf = Pick<GespeicherterAnruf, "id" | "direction" | "callControlId" | "answeredAt" | "costProfile"> & Parameters<CallLifecycle["beendeGescheitertenStart"]>[0];

interface Wege {
  store: {
    aktiveAnrufeMitSchluessel: (schluessel: "konversation", wert: string) => Promise<Anruf[]>;
    anrufstartFehler: AnrufstartFehlerAblage;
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
