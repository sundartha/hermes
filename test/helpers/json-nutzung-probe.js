import { jsonNutzer, testBestand } from "../gemeinsam/json-speicher-nutzung.js";
import { ROOT } from "../helpers.js";

const PROBE_DATEI = "test/gemeinsam/probe-nutzt-nur-neue-fassungen.test.js";

export function probeZaehltAlsJsonNutzer(hilfeImBereich, namen) {
  const quelle = [
    `import { ${namen.join(", ")} } from "./${hilfeImBereich}";`,
    ...namen.map((name) => `await ${name}();`),
  ].join("\n");
  const bestand = new Map([...testBestand(ROOT), [PROBE_DATEI, quelle]]);
  return jsonNutzer(bestand).includes(PROBE_DATEI);
}
