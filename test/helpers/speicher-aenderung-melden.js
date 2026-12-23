const SCHREIBEND = /\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE)\b/i;
const TRANSAKTIONSENDE = /^\s*(COMMIT|END|ROLLBACK)\s*;?\s*$/i;
const FESTSCHREIBEN = /^\s*(COMMIT|END)\b/i;
const ZEILENSPERRE = /\bFOR\s+(NO\s+KEY\s+)?UPDATE\b/gi;

export const MELDUNG_SPEICHER_AENDERUNG = Object.freeze({ art: "aenderung", quelle: "speicher" });

function anfrageText(anfrage) {
  if (typeof anfrage === "string") return anfrage;
  return typeof anfrage?.text === "string" ? anfrage.text : "";
}

export const istSchreibend = (anfrage) => SCHREIBEND.test(anfrageText(anfrage).replace(ZEILENSPERRE, ""));

export function schreibBeobachter() {
  let geschrieben = false;
  return (anfrage) => {
    const text = anfrageText(anfrage);
    if (TRANSAKTIONSENDE.test(text)) {
      const melden = geschrieben && FESTSCHREIBEN.test(text);
      geschrieben = false;
      return melden;
    }
    const schreibend = istSchreibend(text);
    if (schreibend) geschrieben = true;
    return schreibend;
  };
}

export function aenderungAnEltern(prozess, meldung = MELDUNG_SPEICHER_AENDERUNG) {
  return () => {
    if (!prozess.connected) return;
    prozess.send(meldung, () => {});
  };
}

export function meldeNachSchreiben(abfrage, melden) {
  const meldet = schreibBeobachter();
  return async (text, werte) => {
    const ergebnis = await abfrage(text, werte);
    if (!meldet(text)) return ergebnis;
    try {
      melden();
    } catch {
      return ergebnis;
    }
    return ergebnis;
  };
}
