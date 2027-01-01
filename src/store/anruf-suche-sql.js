import { fehlerText } from "../utils/eingang.ts";

const FEHLER = "[pg] anruf-suche lesen fehlgeschlagen:";

export function macheAnrufSucheSql({ anrufFinden, geschrieben }) {
  const stapel = new Map();

  async function belegteKennungen(callId, kennungen) {
    try {
      return await anrufFinden.konversationenAndererAnrufe(callId, kennungen);
    } catch (err) {
      console.error(FEHLER, fehlerText(err));
      throw err;
    }
  }

  function arbeiteStapelAb(callId, wartende) {
    stapel.delete(callId);
    geschrieben(callId)
      .then(() => belegteKennungen(callId, wartende.map(({ konversationId }) => konversationId)))
      .then(
        (belegt) => {
          for (const { konversationId, ok } of wartende) ok(belegt.has(konversationId));
        },
        (err) => {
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
