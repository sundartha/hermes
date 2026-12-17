import { BESTAND_OPTION, bestandDerDatei, knotenSchluessel } from "./bestand.js";

const MELDUNG =
  "Eine Map oder ein Set auf Modulebene ist Zustand, den jeder Aufruf und jeder Test mitschleppt. Lege die Sammlung innerhalb einer Funktion an oder halte den Zustand im Speicher; neue modulweite Sammlungen kommen nicht in tools/basis/modulweite-sammlung.json.";
const UEBERHOLT =
  "Der Eintrag in tools/basis/modulweite-sammlung.json ist überholt: Die Stelle gibt es nicht mehr. Nimm den Eintrag aus der Liste.";
const SAMMLUNGEN = new Set(["Map", "Set"]);
const UMHUELLUNGEN = new Set(["TSAsExpression", "TSNonNullExpression", "TSSatisfiesExpression"]);

function ohneUmhuellung(knoten) {
  return knoten !== null && UMHUELLUNGEN.has(knoten.type) ? ohneUmhuellung(knoten.expression) : knoten;
}

function istNeueSammlung(init) {
  const knoten = ohneUmhuellung(init);
  return knoten?.type === "NewExpression" && knoten.callee.type === "Identifier" && SAMMLUNGEN.has(knoten.callee.name);
}

function deklaration(anweisung) {
  const inhalt = anweisung.type === "ExportNamedDeclaration" ? anweisung.declaration : anweisung;
  return inhalt?.type === "VariableDeclaration" ? inhalt : undefined;
}

export function modulweiteSammlungen(programm) {
  const deklarationen = programm.body.map(deklaration).filter((eintrag) => eintrag !== undefined);
  const deklaratoren = deklarationen.flatMap((eintrag) => eintrag.declarations);
  return deklaratoren.filter((deklarator) => istNeueSammlung(deklarator.init));
}

export default {
  meta: {
    type: "problem",
    schema: [BESTAND_OPTION],
    messages: { modulweiteSammlung: MELDUNG, ueberholt: UEBERHOLT },
  },
  create(context) {
    return {
      Program(programm) {
        const { sourceCode } = context;
        const bestand = bestandDerDatei(context);
        for (const deklarator of modulweiteSammlungen(programm)) {
          if (bestand.eingefroren(knotenSchluessel(sourceCode, bestand.datei, deklarator))) continue;
          context.report({ node: deklarator, messageId: "modulweiteSammlung" });
        }
        for (let rest = bestand.uebrig(); rest > 0; rest -= 1) context.report({ node: programm, messageId: "ueberholt" });
      },
    };
  },
};
