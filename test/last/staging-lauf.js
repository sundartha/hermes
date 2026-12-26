import { fuehreStagingLastlaufAus } from "../../scripts/last/staging.mjs";
import { renderAntwort } from "./staging-soll.js";
import { RENDER_LOKAL } from "./staging-zugaenge.js";

export async function fuehreMitRenderAus(optionen, render = {}) {
  const echtesFetch = globalThis.fetch;
  globalThis.fetch = async (adresse, anfrage) =>
    String(adresse).startsWith(`${RENDER_LOKAL}/services/`) ? renderAntwort(adresse, { art: optionen.umgebung.ART, ...render }) : echtesFetch(adresse, anfrage);
  try {
    return await fuehreStagingLastlaufAus(optionen);
  } finally {
    globalThis.fetch = echtesFetch;
  }
}
