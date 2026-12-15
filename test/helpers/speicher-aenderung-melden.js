const SCHREIBEND = /\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|COMMIT)\b/i;
const ZEILENSPERRE = /\bFOR\s+(NO\s+KEY\s+)?UPDATE\b/gi;

export const MELDUNG_SPEICHER_AENDERUNG = Object.freeze({ art: "aenderung", quelle: "speicher" });

function anfrageText(anfrage) {
  if (typeof anfrage === "string") return anfrage;
  return typeof anfrage?.text === "string" ? anfrage.text : "";
}

export const istSchreibend = (anfrage) => SCHREIBEND.test(anfrageText(anfrage).replace(ZEILENSPERRE, ""));

export function aenderungAnEltern(prozess, meldung = MELDUNG_SPEICHER_AENDERUNG) {
  return () => {
    if (!prozess.connected) return;
    prozess.send(meldung, () => {});
  };
}

export function meldeNachSchreiben(abfrage, melden) {
  return async (text, werte) => {
    const ergebnis = await abfrage(text, werte);
    if (!istSchreibend(text)) return ergebnis;
    try {
      melden();
    } catch {
      return ergebnis;
    }
    return ergebnis;
  };
}
