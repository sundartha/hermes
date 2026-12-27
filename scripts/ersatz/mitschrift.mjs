import { antworteJson, HTTP_OK, HTTP_UNGUELTIG, passtAufWege, unbekannterWeg, weg } from "./hilfe.mjs";

const ANFRAGEN_PFAD = "/ersatz/anfragen";
const HTTP_KONFLIKT = 409;

const roheAbfrage = (adresse) => adresse.split("?").slice(1).join("?");

export function erzeugeMitschrift(werte, kenntWeg) {
  const anfragen = [];
  const istAn = () => werte.mitschrift === "an";

  return {
    name: "ersatz",
    zugang: () => "bearer",
    wege: [weg("GET", ANFRAGEN_PFAD)],
    behandle({ abfrage, antwort }) {
      if (!istAn()) return antworteJson(antwort, HTTP_KONFLIKT, { fehler: 'die Mitschrift ist aus, einschalten mit POST /ersatz/einstellungen {"mitschrift":"an"}' });
      if (abfrage.size === 0) return antworteJson(antwort, HTTP_OK, anfragen);
      const [methode, pfad] = [abfrage.get("methode"), abfrage.get("pfad")];
      if (!kenntWeg(methode, pfad)) return antworteJson(antwort, HTTP_UNGUELTIG, { fehler: unbekannterWeg(methode, pfad) });
      const passt = passtAufWege([weg(methode, pfad)]);
      return antworteJson(antwort, HTTP_OK, anfragen.filter((eintrag) => passt(eintrag.methode, eintrag.pfad)));
    },
    schreibeAuf({ anfrage, pfad, inhalt }) {
      if (istAn()) anfragen.push({ methode: anfrage.method, pfad, abfrage: roheAbfrage(anfrage.url), kopf: anfrage.headers, inhalt });
    },
    leere: () => anfragen.splice(0),
  };
}
