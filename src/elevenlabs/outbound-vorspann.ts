import { eroeffnungFuerAnruf } from "./outbound.ts";
import type { Anrufspeicher } from "./outbound.ts";
import type { Anruf } from "./outbound-typen.ts";
import { erzeugeVorspann } from "./vorspann-erzeugen.ts";
import type { Synthese, Vorspann } from "./vorspann-erzeugen.ts";

export function makeVorspannErzeuger({ store, synthese }: { store: Pick<Anrufspeicher, "tenantContext">; synthese: Synthese }): (call: Anruf) => Promise<Vorspann> {
  return (call) => erzeugeVorspann({ eroeffnung: eroeffnungFuerAnruf({ store, call }), synthese });
}
