const FEHLER = "[pg] anruf-suche lesen fehlgeschlagen:";

export function macheAnrufSucheSql({ anrufFinden, geschrieben }) {
  const stapel = new Map();
  const belegteKennungen = (callId, kennungen) =>
    anrufFinden.konversationenAndererAnrufe(callId, kennungen).catch((err) => {
      console.error(FEHLER, err.message);
      throw err;
    });
  const arbeiteStapelAb = (callId) => {
    const wartende = stapel.get(callId);
    stapel.delete(callId);
    geschrieben(callId)
      .then(() => belegteKennungen(callId, wartende.map((eintrag) => eintrag.konversationId)))
      .then(
        (belegt) => wartende.forEach((eintrag) => eintrag.ok(belegt.has(eintrag.konversationId))),
        (err) => wartende.forEach((eintrag) => eintrag.fehl(err)),
      );
  };
  const einreihenInStapel = (callId, konversationId) =>
    new Promise((ok, fehl) => {
      const eintrag = { konversationId, ok, fehl };
      if (stapel.has(callId)) return stapel.get(callId).push(eintrag);
      stapel.set(callId, [eintrag]);
      queueMicrotask(() => arbeiteStapelAb(callId));
    });
  return {
    anderesMitKonversation: (callId, konversationId) => einreihenInStapel(callId, konversationId),
  };
}
