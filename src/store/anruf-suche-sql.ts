import { fehlerText } from "../utils/eingang.ts";
import type { AnrufFinden } from "./anruf-finden.ts";

const FEHLER = "[pg] anruf-suche lesen fehlgeschlagen:";

interface Abhaengigkeiten {
  anrufFinden: Pick<AnrufFinden, "konversationenAndererAnrufe">;
  geschrieben: (callId: string) => Promise<void>;
}

interface Wartend {
  konversationId: string;
  ok: (belegt: boolean) => void;
  fehl: (fehler: unknown) => void;
}

interface AnrufSuche {
  anderesMitKonversation: (callId: string, konversationId: string) => Promise<boolean>;
}

export function macheAnrufSucheSql({ anrufFinden, geschrieben }: Abhaengigkeiten): AnrufSuche {
  const stapel = new Map<string, Wartend[]>();

  async function belegteKennungen(callId: string, kennungen: string[]): Promise<Set<string>> {
    try {
      return await anrufFinden.konversationenAndererAnrufe(callId, kennungen);
    } catch (err) {
      console.error(FEHLER, fehlerText(err));
      throw err;
    }
  }

  function arbeiteStapelAb(callId: string, wartende: Wartend[]): void {
    stapel.delete(callId);
    geschrieben(callId)
      .then(() => belegteKennungen(callId, wartende.map(({ konversationId }) => konversationId)))
      .then(
        (belegt) => {
          for (const { konversationId, ok } of wartende) ok(belegt.has(konversationId));
        },
        (err: unknown) => {
          for (const { fehl } of wartende) fehl(err);
        },
      );
  }

  return {
    anderesMitKonversation: (callId, konversationId) =>
      new Promise((ok, fehl) => {
        const eintrag = { konversationId, ok, fehl };
        const offen = stapel.get(callId);
        if (offen) {
          offen.push(eintrag);
          return;
        }
        const wartende = [eintrag];
        stapel.set(callId, wartende);
        queueMicrotask(() => {
          arbeiteStapelAb(callId, wartende);
        });
      }),
  };
}
