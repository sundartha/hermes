import { eroeffnungFuerAnruf } from "./outbound.js";
import { erzeugeVorspann } from "./vorspann-erzeugen.ts";
import type { Synthese, Vorspann } from "./vorspann-erzeugen.ts";

type Bestandstexte = (bestand: { name: string; schluessel: readonly string[] }, sprache: unknown) => Promise<Record<string, string> | null>;

export function makeVorspannErzeuger({
  store,
  texte,
  synthese,
}: {
  store: unknown;
  texte?: { texteFuer: Bestandstexte };
  synthese: Synthese;
}): (call: unknown) => Promise<Vorspann> {
  return async (call) => erzeugeVorspann({ eroeffnung: await eroeffnungFuerAnruf({ store, texte, call }), synthese });
}
