export const laufendeAusgaben = new Set();

export const attrappenFehler = new Set();

const aufgehobeneAusgaben = new Set();
const aufgehobeneFehler = new Set();

export function hebeAusgabenAuf() {
  laufendeAusgaben.forEach((ausgabe) => aufgehobeneAusgaben.add(ausgabe));
  attrappenFehler.forEach((fehler) => aufgehobeneFehler.add(fehler));
}

export function entnimmAufgehobeneAusgaben() {
  const instanzen = [...aufgehobeneAusgaben].map(
    (ausgabe, index) => `--- Ausgabe Instanz ${index + 1} ---\n${ausgabe.text}`,
  );
  const fehler = aufgehobeneFehler.size > 0 ? ["Fehler der Attrappe:", ...aufgehobeneFehler] : [];
  aufgehobeneAusgaben.clear();
  aufgehobeneFehler.clear();
  return [...instanzen, ...fehler].join("\n");
}
