import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const SDK_URL = pathToFileURL(createRequire(import.meta.url).resolve("@opentelemetry/sdk-metrics")).href;

const werfendeMessgroesse = ({ name, anlegen, erfassen, nurBei, meldung }) => [
  `const { MeterProvider } = await import(${JSON.stringify(SDK_URL)});`,
  "const echt = MeterProvider.prototype.getMeter;",
  "MeterProvider.prototype.getMeter = function (...args) {",
  "  const meter = echt.apply(this, args);",
  `  const echteMessgroesse = meter.${anlegen}.bind(meter);`,
  `  meter.${anlegen} = (name, ...rest) => {`,
  "    const messgroesse = echteMessgroesse(name, ...rest);",
  `    const erfasse = messgroesse.${erfassen}.bind(messgroesse);`,
  `    const betroffen = (merkmale) => Object.entries(${JSON.stringify(nurBei)}).every(([merkmal, wert]) => merkmale?.[merkmal] === wert);`,
  `    if (name === ${JSON.stringify(name)}) messgroesse.${erfassen} = (wert, merkmale) => {`,
  "      if (!betroffen(merkmale)) return erfasse(wert, merkmale);",
  `      console.log(${JSON.stringify(meldung)});`,
  '      throw new Error("Messung kaputt");',
  "    };",
  "    return messgroesse;",
  "  };",
  "  return meter;",
  "};",
].join("\n");

function messungWirft(messgroesse) {
  const meldung = `[test-sonde] ${messgroesse.name} erfassen wirft`;
  const skript = werfendeMessgroesse({ ...messgroesse, meldung });
  return {
    umgebung: { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(skript)}` },
    gescheitert: ({ stdout }) => stdout.split("\n").filter((zeile) => zeile === meldung).length,
  };
}

export const histogrammWirft = (name, nurBei = {}) => messungWirft({ name, nurBei, anlegen: "createHistogram", erfassen: "record" });
export const zaehlerWirft = (name, nurBei = {}) => messungWirft({ name, nurBei, anlegen: "createCounter", erfassen: "add" });
