import { eroeffnungFuerAnruf } from "./outbound.js";
import { erzeugeVorspann } from "./vorspann-erzeugen.js";

export function makeVorspannErzeuger({ store, synthese }) {
  return (call) => erzeugeVorspann({ eroeffnung: eroeffnungFuerAnruf({ store, call }), synthese });
}
