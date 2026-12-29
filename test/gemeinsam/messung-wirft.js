import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const SDK_URL = pathToFileURL(createRequire(import.meta.url).resolve("@opentelemetry/sdk-metrics")).href;

const werfendeMessgroesse = ({ name, anlegen, erfassen, meldung }) => [
  `const { MeterProvider } = await import(${JSON.stringify(SDK_URL)});`,
  "const echt = MeterProvider.prototype.getMeter;",
  "MeterProvider.prototype.getMeter = function (...args) {",
  "  const meter = echt.apply(this, args);",
  `  const echteMessgroesse = meter.${anlegen}.bind(meter);`,
  `  meter.${anlegen} = (name, ...rest) => {`,
  "    const messgroesse = echteMessgroesse(name, ...rest);",
  `    if (name === ${JSON.stringify(name)}) messgroesse.${erfassen} = () => { console.log(${JSON.stringify(meldung)}); throw new Error("Messung kaputt"); };`,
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

export const histogrammWirft = (name) => messungWirft({ name, anlegen: "createHistogram", erfassen: "record" });
export const zaehlerWirft = (name) => messungWirft({ name, anlegen: "createCounter", erfassen: "add" });
