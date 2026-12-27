import { antworteJson, HTTP_OK, HTTP_UNGUELTIG, jsonVon, passtAufWege, unbekannterWeg, weg } from "./hilfe.mjs";

const BESTELLUNGEN_PFAD = "/ersatz/bestellungen";
const STATUS_MINDESTENS = 200;
const STATUS_HOECHSTENS = 599;
const ALLE = "alle";
const VORGABEN = Object.freeze({ inhalt: "", anzahl: 1 });

const REGELN = new Map([
  ["status", { gilt: (wert) => Number.isInteger(wert) && wert >= STATUS_MINDESTENS && wert <= STATUS_HOECHSTENS, erlaubt: `eine ganze Zahl von ${STATUS_MINDESTENS} bis ${STATUS_HOECHSTENS}` }],
  ["inhalt", { gilt: (wert) => typeof wert === "string", erlaubt: "Text" }],
  ["anzahl", { gilt: (wert) => wert === ALLE || (Number.isInteger(wert) && wert >= 1), erlaubt: `eine ganze Zahl ab 1 oder "${ALLE}"` }],
]);
const ANGABEN = ["methode", "pfad", ...REGELN.keys()];

export function pruefeBestellung(koerper, kenntWeg) {
  const fremd = Object.keys(koerper).find((name) => !ANGABEN.includes(name));
  if (fremd !== undefined) return { fehler: `${fremd} gibt es nicht, erlaubt sind ${ANGABEN.join(", ")}` };
  if (!kenntWeg(koerper.methode, koerper.pfad)) return { fehler: unbekannterWeg(koerper.methode, koerper.pfad) };
  const bestellung = { ...VORGABEN, ...koerper };
  const verletzt = [...REGELN].find(([name, { gilt }]) => !gilt(bestellung[name]));
  if (verletzt) return { fehler: `${verletzt[0]} muss ${verletzt[1].erlaubt} sein` };
  return { bestellung };
}

export function erzeugeBestellungen(kenntWeg) {
  const offene = new Map();
  let vergeben = 0;

  const nimmAn = ({ methode, pfad, status, inhalt, anzahl }) => {
    vergeben += 1;
    const id = `bestellung_${vergeben}`;
    offene.set(id, { passt: passtAufWege([weg(methode, pfad)]), status, inhalt, uebrig: anzahl === ALLE ? Infinity : anzahl });
    return id;
  };

  return {
    name: "ersatz",
    zugang: () => "bearer",
    wege: [weg("POST", BESTELLUNGEN_PFAD)],
    behandle({ roh, antwort }) {
      const { bestellung, fehler } = pruefeBestellung(jsonVon(roh), kenntWeg);
      if (fehler) return antworteJson(antwort, HTTP_UNGUELTIG, { fehler });
      return antworteJson(antwort, HTTP_OK, { id: nimmAn(bestellung) });
    },
    nimmNaechste(methode, pfad) {
      const gefunden = [...offene].find(([, { passt }]) => passt(methode, pfad));
      if (!gefunden) return undefined;
      const [id, bestellung] = gefunden;
      bestellung.uebrig -= 1;
      if (bestellung.uebrig === 0) offene.delete(id);
      return bestellung;
    },
  };
}
