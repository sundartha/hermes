import { aufZehntel } from "./messwert.mjs";

export function beurteileAnsturm({ dieser, fruehere }) {
  const [letzter] = fruehere;
  if (!dieser.gueltig || letzter === undefined) return { rot: false };
  const schwankung = Math.max(...fruehere.map(({ abstand }) => abstand));
  return { rot: aufZehntel(letzter.durchschnitt - dieser.durchschnitt) > schwankung, letzter, schwankung };
}
