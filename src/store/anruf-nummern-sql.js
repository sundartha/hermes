const FEHLER = "[pg] anruf-nummern lesen fehlgeschlagen:";

export function macheAnrufNummernSql({ anrufFinden }) {
  return {
    aktivBelegt: (e164) => {
      if (!e164) return Promise.resolve(false);
      return anrufFinden.nummerImAnruf(e164).catch((err) => {
        console.error(FEHLER, err.message);
        throw err;
      });
    },
  };
}
