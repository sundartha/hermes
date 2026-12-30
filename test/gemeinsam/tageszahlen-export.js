import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { OTLP_MESSWERTE_TOKEN } from "./erfundene-geheimnisse.js";
import { messwerte, startEmpfaenger } from "./otlp-empfaenger.js";

const NUR_VON_HAND_MS = 3_600_000;
export const zahl = (punkt) => Number(punkt.asDouble ?? punkt.asInt);

export const merkmaleVon = (punkt) => Object.fromEntries(punkt.attributes.map(({ key, value }) => [key, value.stringValue]));
export const punkteVon = (export_, name) => messwerte(export_)[name]?.punkte ?? [];

export const anmeldungenHeute = (export_) => punkteVon(export_, "hermes.today.signups").map(zahl);
export const abosJeTarif = (export_) => Object.fromEntries(punkteVon(export_, "hermes.subscriptions").map((punkt) => [merkmaleVon(punkt).plan, zahl(punkt)]));

export const starteTageszahlenExport = (t, tagessummen) => starteExport(t, { tagessummen });

export async function starteExport(t, quellen) {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, token: OTLP_MESSWERTE_TOKEN, intervallMs: NUR_VON_HAND_MS, ...quellen });
  t.after(async () => {
    await telemetrie.stoppe();
    await empfaenger.stop();
  });
  return async function naechsterExport() {
    await telemetrie.spuele();
    return empfaenger.exporte.at(-1);
  };
}
