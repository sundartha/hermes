import { type Eroeffnungsanruf, type Eroeffnungsquellen, eroeffnungFuerAnruf } from "./eroeffnung.ts";
import { type Synthese, type Vorspann, erzeugeVorspann } from "./vorspann-erzeugen.ts";

export function makeVorspannErzeuger({
  store,
  texte,
  synthese,
}: Eroeffnungsquellen & { synthese: Synthese }): (call: Eroeffnungsanruf) => Promise<Vorspann> {
  return async (call) => erzeugeVorspann({ eroeffnung: await eroeffnungFuerAnruf({ store, texte, call }), synthese });
}
