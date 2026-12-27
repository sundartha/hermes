import { antworteJson, HTTP_OK, HTTP_UNGUELTIG, passtAufWege, unbekannterWeg, weg } from "./hilfe.mjs";

const ANFRAGEN_PFAD = "/ersatz/anfragen";
const HTTP_KONFLIKT = 409;
const MINDESTENS = "mindestens";
const GANZE_ZAHL_AB_1 = /^[1-9]\d*$/;

const roheAbfrage = (adresse) => adresse.split("?").slice(1).join("?");

function pruefeFrage(abfrage, kenntWeg) {
  const mindestens = abfrage.get(MINDESTENS);
  if (mindestens !== null && !GANZE_ZAHL_AB_1.test(mindestens)) return { fehler: `${MINDESTENS} muss eine ganze Zahl ab 1 sein` };
  const frage = { mindestens: Number(mindestens) };
  if ([...abfrage.keys()].every((name) => name === MINDESTENS)) return { ...frage, passt: () => true };
  const [methode, pfad] = [abfrage.get("methode"), abfrage.get("pfad")];
  if (!kenntWeg(methode, pfad)) return { fehler: unbekannterWeg(methode, pfad) };
  return { ...frage, passt: passtAufWege([weg(methode, pfad)]) };
}

export function erzeugeMitschrift(werte, kenntWeg) {
  const anfragen = [];
  const wartende = new Set();
  const istAn = () => werte.mitschrift === "an";

  const beantworte = (wartender) => {
    const { antwort, passt, mindestens } = wartender;
    const passende = anfragen.filter((eintrag) => passt(eintrag.methode, eintrag.pfad));
    if (istAn() && passende.length < mindestens) return;
    wartende.delete(wartender);
    if (istAn()) antworteJson(antwort, HTTP_OK, passende);
    else antworteJson(antwort, HTTP_KONFLIKT, { fehler: 'die Mitschrift ist aus, einschalten mit POST /ersatz/einstellungen {"mitschrift":"an"}' });
  };

  return {
    name: "ersatz",
    zugang: () => "bearer",
    wege: [weg("GET", ANFRAGEN_PFAD)],
    behandle({ abfrage, antwort }) {
      const { fehler, passt, mindestens } = pruefeFrage(abfrage, kenntWeg);
      if (fehler) return antworteJson(antwort, HTTP_UNGUELTIG, { fehler });
      const wartender = { antwort, passt, mindestens };
      wartende.add(wartender);
      antwort.once("close", () => wartende.delete(wartender));
      return beantworte(wartender);
    },
    schreibeAuf({ anfrage, pfad, inhalt }) {
      if (!istAn()) return;
      anfragen.push({ methode: anfrage.method, pfad, abfrage: roheAbfrage(anfrage.url), kopf: anfrage.headers, inhalt });
      wartende.forEach(beantworte);
    },
    leere() {
      anfragen.splice(0);
      wartende.forEach(beantworte);
    },
  };
}
