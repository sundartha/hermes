import { eroeffnungFuerAnruf } from "./outbound.js";
import { erzeugeVorspann } from "./vorspann-erzeugen.ts";
import type { Synthese, Vorspann } from "./vorspann-erzeugen.ts";

export function makeVorspannErzeuger({ store, synthese }: { store: unknown; synthese: Synthese }): (call: unknown) => Promise<Vorspann> {
  return async (call) => erzeugeVorspann({ eroeffnung: await eroeffnungFuerAnruf({ store, call }), synthese });
}
