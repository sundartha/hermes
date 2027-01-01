import { type GespeicherterAnruf, beendetMsAus, elevenLabsWaehlt, ersterAbrufMs } from "../begriffe/eingang.ts";
import { ergebnisWartezeitMs } from "../config.ts";
import { fehlerText } from "../utils/eingang.ts";
import { ABFRAGE_FRIST_FEHLER } from "./gespraech-abrufen.ts";

type Anruf = Pick<GespeicherterAnruf, "id" | "tenantId" | "costProfile">;

interface Abhaengigkeiten {
  store: {
    recordElevenlabsConversationId: (callId: string, conversationId: string) => Promise<unknown>;
    leseCall: (callId: string) => Promise<Pick<GespeicherterAnruf, "endedAt"> | null>;
    ergebnisVerschieben: (call: Anruf, faelligAt: string) => Promise<unknown>;
  };
  planeNaechsteAbfrage: (call: Anruf) => Promise<void>;
  wendeStartfehlerAn: (conversationId: string) => Promise<unknown>;
}

export function macheAnrufstartFesthalten({
  store,
  planeNaechsteAbfrage,
  wendeStartfehlerAn,
}: Abhaengigkeiten): (call: Anruf, conversationId: string) => Promise<void> {
  async function speichereKennung(call: Anruf, conversationId: string): Promise<void> {
    try {
      await store.recordElevenlabsConversationId(call.id, conversationId);
    } catch (fehler) {
      console.error(`[pg] Gespraechskennung nicht gespeichert call=${call.id} conversation=${conversationId}: ${fehlerText(fehler)}`);
    }
  }

  async function stelleErgebnisFaellig(call: Anruf): Promise<void> {
    try {
      const gespeichert = await store.leseCall(call.id);
      if (!gespeichert?.endedAt) return;
      const faelligMs = ersterAbrufMs({ beendetMs: beendetMsAus(gespeichert.endedAt), wartezeitMs: ergebnisWartezeitMs });
      await store.ergebnisVerschieben(call, new Date(faelligMs).toISOString());
    } catch (fehler) {
      console.error(ABFRAGE_FRIST_FEHLER, call.id, String(fehler));
    }
  }

  async function wendeFruehenStartfehlerAn(call: Anruf, conversationId: string): Promise<void> {
    try {
      await wendeStartfehlerAn(conversationId);
    } catch (fehler) {
      console.error(`[el-meldung] frueher Startfehler nicht angewendet call=${call.id}: ${fehlerText(fehler)}`);
    }
  }

  return async function haltAnrufStartFest(call, conversationId) {
    await speichereKennung(call, conversationId);
    if (elevenLabsWaehlt(call)) await stelleErgebnisFaellig(call);
    else await planeNaechsteAbfrage(call);
    await wendeFruehenStartfehlerAn(call, conversationId);
  };
}
