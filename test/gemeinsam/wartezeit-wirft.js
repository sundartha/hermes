import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

import { WARTEZEIT } from "./wartezeit-export.js";

const SDK_URL = pathToFileURL(createRequire(import.meta.url).resolve("@opentelemetry/sdk-metrics")).href;
const MESSUNG_WIRFT = "[test-sonde] Wartezeit erfassen wirft";
const WERFENDE_WARTEZEIT = [
  `const { MeterProvider } = await import(${JSON.stringify(SDK_URL)});`,
  "const echt = MeterProvider.prototype.getMeter;",
  "MeterProvider.prototype.getMeter = function (...args) {",
  "  const meter = echt.apply(this, args);",
  "  const echtesHistogramm = meter.createHistogram.bind(meter);",
  "  meter.createHistogram = (name, ...rest) => {",
  "    const histogramm = echtesHistogramm(name, ...rest);",
  `    if (name === ${JSON.stringify(WARTEZEIT)}) histogramm.record = () => { console.log(${JSON.stringify(MESSUNG_WIRFT)}); throw new Error("Messung kaputt"); };`,
  "    return histogramm;",
  "  };",
  "  return meter;",
  "};",
].join("\n");

export const WERFENDE_WARTEZEIT_UMGEBUNG = { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(WERFENDE_WARTEZEIT)}` };

export function gescheiterteMessungen({ stdout }) {
  return stdout.split("\n").filter((zeile) => zeile === MESSUNG_WIRFT).length;
}
