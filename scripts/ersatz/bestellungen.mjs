import { antworteJson, findeInRouten, HTTP_NICHT_GEFUNDEN, HTTP_OK, HTTP_UNGUELTIG, jsonVon, passtAufWege, unbekannterWeg, weg } from "./hilfe.mjs";

const BESTELLEN = weg("POST", "/ersatz/bestellungen");
const ZURUECKNEHMEN = weg("DELETE", "/ersatz/bestellungen/{id}");
const STATUS_MINDESTENS = 200;
const STATUS_HOECHSTENS = 599;
const ALLE = "alle";
const SOFORT = "sofort";
const BEIM_ZURUECKNEHMEN = "beim_zuruecknehmen";

const REGELN = new Map([
  ["status", { gilt: (wert) => Number.isInteger(wert) && wert >= STATUS_MINDESTENS && wert <= STATUS_HOECHSTENS, erlaubt: `eine ganze Zahl von ${STATUS_MINDESTENS} bis ${STATUS_HOECHSTENS}` }],
  ["inhalt", { gilt: (wert) => typeof wert === "string", erlaubt: "Text" }],
  ["ausbleibt", { gilt: (wert) => wert === true, erlaubt: "true" }],
  ["anzahl", { gilt: (wert) => wert === ALLE || (Number.isInteger(wert) && wert >= 1), erlaubt: `eine ganze Zahl ab 1 oder "${ALLE}"` }],
  ["wirkt", { gilt: (wert, { ausbleibt }) => wert === SOFORT || (wert === BEIM_ZURUECKNEHMEN && ausbleibt === true), erlaubt: `"${SOFORT}" oder "${BEIM_ZURUECKNEHMEN}" (nur mit ausbleibt)` }],
  ["feld", { gilt: (wert) => typeof wert === "string" && wert !== "", erlaubt: "der Name eines Formularfelds" }],
  ["enthaelt", { gilt: (wert) => typeof wert === "string" && wert !== "", erlaubt: "ein nicht leerer Text" }],
]);
const FREIWILLIG = ["wirkt", "feld", "enthaelt"];
const ANGABEN = ["methode", "pfad", ...REGELN.keys()];
const ANTWORT = Object.freeze({ noetig: ["status", "inhalt", "anzahl"], vorgaben: { inhalt: "", anzahl: 1 } });
const KEINE_ANTWORT = Object.freeze({ noetig: ["ausbleibt", "anzahl"], vorgaben: { anzahl: 1 } });

export function pruefeBestellung(koerper, kenntWeg) {
  const fremd = Object.keys(koerper).find((name) => !ANGABEN.includes(name));
  if (fremd !== undefined) return { fehler: `${fremd} gibt es nicht, erlaubt sind ${ANGABEN.join(", ")}` };
  if (!kenntWeg(koerper.methode, koerper.pfad)) return { fehler: unbekannterWeg(koerper.methode, koerper.pfad) };
  const bleibtAus = "ausbleibt" in koerper;
  if (bleibtAus && ("status" in koerper || "inhalt" in koerper)) return { fehler: "ausbleibt gilt nur ohne status und inhalt" };
  const { noetig, vorgaben } = bleibtAus ? KEINE_ANTWORT : ANTWORT;
  const bestellung = { ...vorgaben, ...koerper };
  const zuPruefen = [...noetig, ...FREIWILLIG.filter((name) => name in koerper)];
  const verletzt = zuPruefen.find((name) => !REGELN.get(name).gilt(bestellung[name], bestellung));
  if (verletzt) return { fehler: `${verletzt} muss ${REGELN.get(verletzt).erlaubt} sein` };
  return { bestellung };
}

export function erzeugeBestellungen(kenntWeg) {
  const bestellungen = new Map();
  const gehaltene = new Set();
  let vergeben = 0;

  const nimmAn = ({ methode, pfad, feld, enthaelt, anzahl, wirkt, ...antwortweise }) => {
    vergeben += 1;
    const id = `bestellung_${vergeben}`;
    const { promise: zurueckgenommen, resolve: nimmZurueck } = Promise.withResolvers();
    const passtAufWeg = passtAufWege([weg(methode, pfad)]);
    bestellungen.set(id, {
      ...antwortweise,
      wirktSofort: wirkt === SOFORT,
      wirktBeimZuruecknehmen: wirkt === BEIM_ZURUECKNEHMEN,
      passt: ({ methode: gefragt, pfad: gefragterPfad, roh }) =>
        passtAufWeg(gefragt, gefragterPfad) && (feld === undefined || new URLSearchParams(roh).has(feld)) && (enthaelt === undefined || roh.includes(enthaelt)),
      uebrig: anzahl === ALLE ? Infinity : anzahl,
      zurueckgenommen,
      nimmZurueck,
    });
    return id;
  };

  const bestelle = ({ roh, antwort }) => {
    const { bestellung, fehler } = pruefeBestellung(jsonVon(roh), kenntWeg);
    if (fehler) return antworteJson(antwort, HTTP_UNGUELTIG, { fehler });
    return antworteJson(antwort, HTTP_OK, { id: nimmAn(bestellung) });
  };

  const nimmZurueck = ({ antwort }, id) => {
    const bestellung = bestellungen.get(id);
    if (!bestellung) return antworteJson(antwort, HTTP_NICHT_GEFUNDEN, { fehler: `die Bestellung ${id} gibt es nicht` });
    bestellungen.delete(id);
    bestellung.nimmZurueck();
    return antworteJson(antwort, HTTP_OK, { id });
  };

  const finde = findeInRouten([
    [BESTELLEN, bestelle],
    [ZURUECKNEHMEN, nimmZurueck],
  ]);

  return {
    name: "ersatz",
    zugang: () => "bearer",
    wege: [BESTELLEN, ZURUECKNEHMEN],
    behandle(anfrage) {
      const { ziel, treffer } = finde(anfrage.methode, anfrage.pfad);
      return ziel(anfrage, treffer[1]);
    },
    nimmNaechste(anfrage, antwort) {
      const naechste = [...bestellungen.values()].find(({ uebrig, passt }) => uebrig > 0 && passt(anfrage));
      if (naechste) naechste.uebrig -= 1;
      if (naechste?.ausbleibt) gehaltene.add(antwort);
      return naechste;
    },
    async halte({ zurueckgenommen, wirktBeimZuruecknehmen }, antwort) {
      await (wirktBeimZuruecknehmen ? zurueckgenommen : Promise.race([zurueckgenommen, new Promise((fertig) => antwort.once("close", fertig))]));
      gehaltene.delete(antwort);
    },
    gehalteneAnfragen: () => [...gehaltene].filter(({ destroyed }) => !destroyed).length,
  };
}
